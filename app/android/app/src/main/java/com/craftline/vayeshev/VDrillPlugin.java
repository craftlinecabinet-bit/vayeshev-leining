package com.craftline.vayeshev;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadata;
import android.media.MediaRecorder;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.nio.ShortBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * The hands-free drill's native parts:
 *  - listen(): records from the phone's own microphone (never the car's Bluetooth microphone, never
 *    call mode) until he has sung and then been quiet, and returns that stretch as 16 kHz PCM;
 *  - speak() and beep(): spoken prompts and beeps as ordinary media sound, so they come through the
 *    car speakers like music;
 *  - decodeSlice(): one pasuk of Rabbi Fessel's stored MP3 as 16 kHz PCM, for the comparison;
 *  - recognize(): turns a short recorded utterance ("next", "again") into words with the phone's
 *    speech recognizer, fed from our own recording so the car's microphone is never opened.
 */
@CapacitorPlugin(
    name = "VDrill",
    permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone") }
)
public class VDrillPlugin extends Plugin {

    private static final int RATE = 16000;
    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean stopListening = false;
    private volatile boolean listening = false;

    private TextToSpeech tts;
    private boolean ttsReady = false;
    private boolean ttsFailed = false;
    private final List<Runnable> ttsQueue = new ArrayList<>();
    private final Map<String, PluginCall> ttsCalls = new HashMap<>();
    private int ttsCounter = 0;
    private AudioFocusRequest focusRequest;

    private AudioAttributes mediaAttrs() {
        return new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build();
    }

    private AudioManager audioManager() {
        return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
    }

    private void requestFocus() {
        if (Build.VERSION.SDK_INT >= 26) {
            if (focusRequest == null) {
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(mediaAttrs())
                    .setOnAudioFocusChangeListener(change -> { })
                    .build();
            }
            audioManager().requestAudioFocus(focusRequest);
        }
    }

    private static String modeName(int m) {
        switch (m) {
            case AudioManager.MODE_NORMAL: return "normal";
            case AudioManager.MODE_RINGTONE: return "ringing";
            case AudioManager.MODE_IN_CALL: return "phone call";
            case AudioManager.MODE_IN_COMMUNICATION: return "call mode (internet call)";
            default: return "mode " + m;
        }
    }

    // ---------- listen: record until he has finished ----------

    @PluginMethod
    public void listen(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "listenPerms");
            return;
        }
        doListen(call);
    }

    @PermissionCallback
    private void listenPerms(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) doListen(call);
        else call.reject("The microphone permission was not given");
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        stopListening = true;
        call.resolve();
    }

    private AudioDeviceInfo findBuiltinMic() {
        for (AudioDeviceInfo d : audioManager().getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            if (d.getType() == AudioDeviceInfo.TYPE_BUILTIN_MIC) return d;
        }
        return null;
    }

    @SuppressLint("MissingPermission")
    private void doListen(final PluginCall call) {
        final double maxSeconds = call.getDouble("maxSeconds", 30.0);
        final double silenceSeconds = call.getDouble("silenceSeconds", 1.5);
        final double startTimeout = call.getDouble("startTimeout", 8.0);
        final double ignoreSeconds = call.getDouble("ignoreSeconds", 0.35);
        final double startFactor = call.getDouble("startFactor", 3.0);
        final double endFactor = call.getDouble("endFactor", 2.2);
        if (listening) {
            call.reject("Already listening");
            return;
        }
        listening = true;
        stopListening = false;
        new Thread(() -> {
            AudioRecord rec = null;
            try {
                int minBuf = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                rec = new AudioRecord(MediaRecorder.AudioSource.MIC, RATE, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, Math.max(minBuf * 4, RATE));
                if (rec.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("the microphone could not start");
                AudioDeviceInfo builtin = findBuiltinMic();
                if (builtin != null) rec.setPreferredDevice(builtin);
                final int frame = RATE / 100; // 10 ms
                int capFrames = (int) ((startTimeout + maxSeconds + 2) * 100);
                short[] all = new short[capFrames * frame];
                float[] rms = new float[capFrames];
                short[] buf = new short[frame];
                rec.startRecording();
                String mode = modeName(audioManager().getMode());
                String micUsed = "unknown";
                int ignoreFrames = (int) Math.round(ignoreSeconds * 100);
                int needOn = 8;              // 80 ms of voice to count as a start
                int silenceFrames = (int) Math.round(silenceSeconds * 100);
                int timeoutFrames = (int) Math.round((startTimeout + ignoreSeconds) * 100);
                int maxFrames = (int) Math.round(maxSeconds * 100);
                float floor = -1;
                int n = 0, startFrame = -1, lastVoice = -1, run = 0;
                float peak = 0;
                long lastEmit = 0;
                boolean heard = false;
                while (n < capFrames) {
                    int got = 0;
                    while (got < frame) {
                        int r = rec.read(buf, got, frame - got);
                        if (r < 0) throw new IllegalStateException("microphone read error " + r);
                        got += r;
                    }
                    System.arraycopy(buf, 0, all, n * frame, frame);
                    double s = 0;
                    for (int i = 0; i < frame; i++) {
                        float v = buf[i] / 32768f;
                        s += v * v;
                        if (Math.abs(v) > peak) peak = Math.abs(v);
                    }
                    float r = (float) Math.sqrt(s / frame);
                    rms[n] = r;
                    if (n == 50 && "unknown".equals(micUsed)) {
                        AudioDeviceInfo d = rec.getRoutedDevice();
                        if (d != null) micUsed = d.getType() == AudioDeviceInfo.TYPE_BUILTIN_MIC ? "Phone's own microphone" : ("type " + d.getType());
                    }
                    if (n >= ignoreFrames) {
                        // the noise floor: the quietest stretch heard so far (before he starts)
                        if (startFrame < 0) floor = floor < 0 ? r : Math.min(floor, Math.max(r, 0.0015f));
                        float onT = Math.max(floor * (float) startFactor, 0.008f);
                        float offT = Math.max(floor * (float) endFactor, 0.005f);
                        if (startFrame < 0) {
                            run = r > onT ? run + 1 : 0;
                            if (run >= needOn) {
                                startFrame = n - needOn + 1;
                                lastVoice = n;
                                heard = true;
                            } else if (n >= timeoutFrames) {
                                break;
                            }
                        } else {
                            if (r > offT) lastVoice = n;
                            if (n - lastVoice >= silenceFrames) break;
                            if (n - startFrame >= maxFrames) break;
                        }
                    }
                    n++;
                    long now = System.currentTimeMillis();
                    if (now - lastEmit > 100) {
                        lastEmit = now;
                        JSObject lv = new JSObject();
                        lv.put("rms", r);
                        lv.put("floor", floor);
                        lv.put("started", startFrame >= 0);
                        notifyListeners("level", lv);
                    }
                    if (stopListening) break;
                }
                rec.stop();
                JSObject res = new JSObject();
                res.put("heard", heard);
                res.put("mode", mode);
                res.put("micUsed", micUsed);
                res.put("floor", floor);
                res.put("peak", peak);
                res.put("stopped", stopListening);
                if (heard) {
                    int from = Math.max(0, startFrame - 25);           // 250 ms before he started
                    int to = Math.min(n, lastVoice + 15);               // 150 ms after his last sound
                    int len = (to - from) * frame;
                    byte[] bytes = new byte[len * 2];
                    ByteBuffer bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
                    for (int i = 0; i < len; i++) bb.putShort(all[from * frame + i]);
                    String saveAs = call.getString("saveAs");
                    if (saveAs != null && saveAs.matches("[A-Za-z0-9_.-]+")) saveAttempt(saveAs, bytes);
                    res.put("pcm", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    res.put("sampleRate", RATE);
                    res.put("seconds", len / (double) RATE);
                    res.put("voicedSeconds", (lastVoice - startFrame + 1) / 100.0);
                    res.put("waitedSeconds", startFrame / 100.0);
                }
                call.resolve(res);
            } catch (Exception e) {
                call.reject("Listening failed: " + e.getMessage());
            } finally {
                if (rec != null) rec.release();
                listening = false;
            }
        }).start();
    }

    // ---------- steering-wheel buttons and the car's "now playing" screen ----------

    private MediaSession session;

    private void emitButton(String action) {
        JSObject o = new JSObject();
        o.put("action", action);
        notifyListeners("mediaButton", o);
    }

    @PluginMethod
    public void mediaSession(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        final String title = call.getString("title", "Vayeshev practice");
        final String subtitle = call.getString("subtitle", "Vayeshev");
        final boolean playing = Boolean.TRUE.equals(call.getBoolean("playing", true));
        main.post(() -> {
            try {
                if (on) {
                    if (session == null) {
                        session = new MediaSession(getContext(), "VayeshevDrill");
                        session.setCallback(new MediaSession.Callback() {
                            @Override public void onSkipToNext() { emitButton("next"); }
                            @Override public void onSkipToPrevious() { emitButton("again"); }
                            @Override public void onPause() { emitButton("stop"); }
                            @Override public void onStop() { emitButton("stop"); }
                            @Override public void onPlay() { emitButton("hear"); }
                        });
                    }
                    session.setPlaybackState(new PlaybackState.Builder()
                        .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                            | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_STOP)
                        .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED,
                            PlaybackState.PLAYBACK_POSITION_UNKNOWN, playing ? 1f : 0f)
                        .build());
                    session.setMetadata(new MediaMetadata.Builder()
                        .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                        .putString(MediaMetadata.METADATA_KEY_ARTIST, subtitle)
                        .build());
                    session.setActive(true);
                } else if (session != null) {
                    session.setActive(false);
                    session.release();
                    session = null;
                }
                call.resolve();
            } catch (Exception e) {
                call.reject("Media session: " + e.getMessage());
            }
        });
    }

    // ---------- his recordings: kept on the phone so he can send them for tuning ----------

    private File attemptsDir() {
        File d = new File(getContext().getCacheDir(), "attempts");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private void saveAttempt(String name, byte[] pcm) {
        try {
            File out = new File(attemptsDir(), name + ".wav");
            ByteBuffer h = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);
            h.put("RIFF".getBytes()).putInt(36 + pcm.length).put("WAVE".getBytes());
            h.put("fmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 1)
                .putInt(RATE).putInt(RATE * 2).putShort((short) 2).putShort((short) 16);
            h.put("data".getBytes()).putInt(pcm.length);
            try (FileOutputStream os = new FileOutputStream(out)) {
                os.write(h.array());
                os.write(pcm);
            }
            File[] files = attemptsDir().listFiles((dir, fn) -> fn.endsWith(".wav"));
            if (files != null && files.length > 80) {
                Arrays.sort(files, (a, b) -> Long.compare(a.lastModified(), b.lastModified()));
                for (int i = 0; i < files.length - 80; i++) files[i].delete();
            }
        } catch (Exception ignored) {
        }
    }

    @PluginMethod
    public void shareAttempts(PluginCall call) {
        try {
            Context ctx = getContext();
            File dir = attemptsDir();
            String log = call.getString("log", "");
            try (FileOutputStream os = new FileOutputStream(new File(dir, "log.txt"))) {
                os.write(log.getBytes("UTF-8"));
            }
            ArrayList<Uri> uris = new ArrayList<>();
            File[] files = dir.listFiles();
            if (files != null) for (File f : files) uris.add(FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", f));
            Intent send = new Intent(Intent.ACTION_SEND_MULTIPLE);
            send.setType("*/*");
            send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
            send.putExtra(Intent.EXTRA_SUBJECT, "Vayeshev leining recordings");
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(send, "Send the recordings");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(chooser);
            JSObject r = new JSObject();
            r.put("count", uris.size());
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Could not share: " + e.getMessage());
        }
    }

    // ---------- speak and beep ----------

    private void withTts(Runnable r) {
        main.post(() -> {
            if (ttsReady) {
                r.run();
                return;
            }
            ttsQueue.add(r);
            if (tts != null || ttsFailed) {
                if (ttsFailed) failQueue();
                return;
            }
            tts = new TextToSpeech(getContext(), status -> main.post(() -> {
                if (status == TextToSpeech.SUCCESS) {
                    tts.setLanguage(Locale.US);
                    tts.setAudioAttributes(mediaAttrs());
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) { }
                        @Override public void onDone(String id) { finishTts(id, null); }
                        @Override public void onError(String id) { finishTts(id, "the phone's voice failed"); }
                        @Override public void onStop(String id, boolean interrupted) { finishTts(id, null); }
                    });
                    ttsReady = true;
                    for (Runnable q : ttsQueue) q.run();
                    ttsQueue.clear();
                } else {
                    ttsFailed = true;
                    failQueue();
                }
            }));
        });
    }

    private void failQueue() {
        ttsQueue.clear();
        for (PluginCall c : ttsCalls.values()) c.reject("The phone's text-to-speech voice is not available");
        ttsCalls.clear();
    }

    private void finishTts(String id, String error) {
        PluginCall c;
        synchronized (ttsCalls) {
            c = ttsCalls.remove(id);
        }
        if (c == null) return;
        if (error == null) c.resolve();
        else c.reject(error);
    }

    @PluginMethod
    public void speak(PluginCall call) {
        final String text = call.getString("text", "");
        final float rate = call.getFloat("rate", 1.0f);
        if (ttsFailed) {
            call.reject("The phone's text-to-speech voice is not available");
            return;
        }
        final String id = "u" + (++ttsCounter);
        synchronized (ttsCalls) {
            ttsCalls.put(id, call);
        }
        withTts(() -> {
            requestFocus();
            tts.setSpeechRate(rate);
            int r = tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, id);
            if (r != TextToSpeech.SUCCESS) finishTts(id, "the phone's voice refused the text");
        });
        // ttsCalls holds the call; it is resolved when the voice finishes speaking.
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        main.post(() -> {
            if (tts != null) tts.stop();
            call.resolve();
        });
    }

    @PluginMethod
    public void beep(PluginCall call) {
        final double freq = call.getDouble("freq", 880.0);
        final int ms = call.getInt("ms", 180);
        final double volume = call.getDouble("volume", 0.5);
        new Thread(() -> {
            AudioTrack at = null;
            try {
                requestFocus();
                int rate = 44100;
                int n = rate * ms / 1000;
                short[] s = new short[n];
                int fade = rate / 100;
                for (int i = 0; i < n; i++) {
                    double env = Math.min(1.0, Math.min(i, n - 1 - i) / (double) fade);
                    s[i] = (short) (Math.sin(2 * Math.PI * freq * i / rate) * env * volume * 32767);
                }
                at = new AudioTrack.Builder()
                    .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                    .setAudioFormat(new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(rate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build())
                    .setTransferMode(AudioTrack.MODE_STATIC)
                    .setBufferSizeInBytes(n * 2)
                    .build();
                at.write(s, 0, n);
                at.play();
                Thread.sleep(ms + 30);
                call.resolve();
            } catch (Exception e) {
                call.reject("Beep failed: " + e.getMessage());
            } finally {
                if (at != null) at.release();
            }
        }).start();
    }

    // ---------- decodeSlice: one pasuk of the stored MP3, as 16 kHz PCM ----------

    @PluginMethod
    public void decodeSlice(PluginCall call) {
        final String path = call.getString("path");
        final double from = call.getDouble("from", 0.0);
        final double to = call.getDouble("to", -1.0);
        if (path == null || to <= from) {
            call.reject("path, from and to are required");
            return;
        }
        new Thread(() -> {
            MediaExtractor ex = new MediaExtractor();
            MediaCodec codec = null;
            try {
                ex.setDataSource(path);
                int track = -1;
                MediaFormat fmt = null;
                for (int i = 0; i < ex.getTrackCount(); i++) {
                    MediaFormat f = ex.getTrackFormat(i);
                    String mime = f.getString(MediaFormat.KEY_MIME);
                    if (mime != null && mime.startsWith("audio/")) {
                        track = i;
                        fmt = f;
                        break;
                    }
                }
                if (track < 0) throw new IOException("no sound in the file");
                ex.selectTrack(track);
                long fromUs = (long) (from * 1e6), toUs = (long) (to * 1e6);
                ex.seekTo(Math.max(0, fromUs - 300000), MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
                codec = MediaCodec.createDecoderByType(fmt.getString(MediaFormat.KEY_MIME));
                codec.configure(fmt, null, null, 0);
                codec.start();
                int srcRate = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                int ch = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                boolean isFloat = false;
                int cap = (int) ((to - from + 1) * srcRate) + 8192;
                float[] mono = new float[cap];
                int m = 0;
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                boolean inDone = false, outDone = false;
                long guard = System.currentTimeMillis() + 15000;
                while (!outDone) {
                    if (System.currentTimeMillis() > guard) throw new IOException("decoding took too long");
                    if (!inDone) {
                        int ii = codec.dequeueInputBuffer(10000);
                        if (ii >= 0) {
                            ByteBuffer ib = codec.getInputBuffer(ii);
                            int sz = ex.readSampleData(ib, 0);
                            long t = ex.getSampleTime();
                            if (sz < 0 || t > toUs + 200000) {
                                codec.queueInputBuffer(ii, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                                inDone = true;
                            } else {
                                codec.queueInputBuffer(ii, 0, sz, t, 0);
                                ex.advance();
                            }
                        }
                    }
                    int oi = codec.dequeueOutputBuffer(info, 10000);
                    if (oi == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        MediaFormat of = codec.getOutputFormat();
                        srcRate = of.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                        ch = of.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                        if (Build.VERSION.SDK_INT >= 24 && of.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                            isFloat = of.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT;
                        }
                    } else if (oi >= 0) {
                        ByteBuffer ob = codec.getOutputBuffer(oi);
                        long t0 = info.presentationTimeUs;
                        if (ob != null && info.size > 0) {
                            ob.position(info.offset);
                            ob.limit(info.offset + info.size);
                            ByteBuffer o = ob.slice().order(ByteOrder.nativeOrder());
                            int frames;
                            ShortBuffer sb = null;
                            FloatBuffer fb = null;
                            if (isFloat) {
                                fb = o.asFloatBuffer();
                                frames = fb.remaining() / ch;
                            } else {
                                sb = o.asShortBuffer();
                                frames = sb.remaining() / ch;
                            }
                            for (int f = 0; f < frames; f++) {
                                long t = t0 + (long) (f * 1e6 / srcRate);
                                if (t < fromUs || t >= toUs) continue;
                                float v = 0;
                                for (int c = 0; c < ch; c++) v += isFloat ? fb.get(f * ch + c) : sb.get(f * ch + c) / 32768f;
                                if (m < cap) mono[m++] = v / ch;
                            }
                        }
                        codec.releaseOutputBuffer(oi, false);
                        if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0 || t0 > toUs) outDone = true;
                    }
                }
                // Low-pass (windowed sinc, ~7 kHz) and resample to 16 kHz.
                double ratio = srcRate / (double) RATE;
                int taps = 63, half = taps / 2;
                double fc = 7000.0 / srcRate;
                double[] h = new double[taps];
                double hs = 0;
                for (int k = 0; k < taps; k++) {
                    int x = k - half;
                    double sinc = x == 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
                    double w = 0.54 - 0.46 * Math.cos(2 * Math.PI * k / (taps - 1));
                    h[k] = sinc * w;
                    hs += h[k];
                }
                for (int k = 0; k < taps; k++) h[k] /= hs;
                int outN = (int) Math.floor(m / ratio);
                byte[] bytes = new byte[outN * 2];
                ByteBuffer bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
                for (int i = 0; i < outN; i++) {
                    int c = (int) Math.round(i * ratio);
                    double acc = 0;
                    for (int k = 0; k < taps; k++) {
                        int j = c + k - half;
                        if (j >= 0 && j < m) acc += h[k] * mono[j];
                    }
                    int q = (int) Math.round(Math.max(-1, Math.min(1, acc)) * 32767);
                    bb.putShort((short) q);
                }
                JSObject r = new JSObject();
                r.put("pcm", Base64.encodeToString(bytes, Base64.NO_WRAP));
                r.put("sampleRate", RATE);
                r.put("seconds", outN / (double) RATE);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Could not read the recording: " + e.getMessage());
            } finally {
                if (codec != null) {
                    try { codec.stop(); } catch (Exception ignored) { }
                    codec.release();
                }
                ex.release();
            }
        }).start();
    }

    // ---------- recognize: a short command, from our own recording ----------

    @PluginMethod
    public void recognitionInfo(PluginCall call) {
        JSObject r = new JSObject();
        r.put("available", SpeechRecognizer.isRecognitionAvailable(getContext()));
        r.put("onDevice", Build.VERSION.SDK_INT >= 31 && SpeechRecognizer.isOnDeviceRecognitionAvailable(getContext()));
        r.put("fromOwnRecording", Build.VERSION.SDK_INT >= 33);
        r.put("android", Build.VERSION.SDK_INT);
        call.resolve(r);
    }

    @PluginMethod
    public void recognize(PluginCall call) {
        final String b64 = call.getString("pcm");
        if (b64 == null) {
            call.reject("pcm is required");
            return;
        }
        if (Build.VERSION.SDK_INT < 33) {
            call.reject("Voice commands need Android 13 or newer");
            return;
        }
        main.post(() -> startRecognizer(call, b64));
    }

    private void startRecognizer(final PluginCall call, String b64) {
        final boolean[] done = { false };
        try {
            Context ctx = getContext();
            if (!SpeechRecognizer.isRecognitionAvailable(ctx)) throw new IllegalStateException("no speech recognition on this phone");
            final byte[] pcm = Base64.decode(b64, Base64.NO_WRAP);
            final ParcelFileDescriptor[] pipe = ParcelFileDescriptor.createPipe();
            final SpeechRecognizer sr = SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx)
                ? SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx)
                : SpeechRecognizer.createSpeechRecognizer(ctx);
            final Runnable finish = () -> {
                try { sr.destroy(); } catch (Exception ignored) { }
                try { pipe[0].close(); } catch (Exception ignored) { }
            };
            sr.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) { }
                @Override public void onBeginningOfSpeech() { }
                @Override public void onRmsChanged(float rmsdB) { }
                @Override public void onBufferReceived(byte[] buffer) { }
                @Override public void onEndOfSpeech() { }
                @Override public void onPartialResults(Bundle partialResults) { }
                @Override public void onEvent(int eventType, Bundle params) { }
                @Override public void onResults(Bundle b) {
                    if (done[0]) return;
                    done[0] = true;
                    JSArray arr = new JSArray();
                    ArrayList<String> list = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                    if (list != null) for (String s : list) arr.put(s);
                    JSObject r = new JSObject();
                    r.put("texts", arr);
                    call.resolve(r);
                    finish.run();
                }
                @Override public void onError(int error) {
                    if (done[0]) return;
                    done[0] = true;
                    JSObject r = new JSObject();
                    r.put("texts", new JSArray());
                    r.put("error", error);
                    call.resolve(r);
                    finish.run();
                }
            });
            Intent it = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            it.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            it.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US");
            it.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5);
            it.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true);
            it.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, pipe[0]);
            it.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1);
            it.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT);
            it.putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, RATE);
            sr.startListening(it);
            new Thread(() -> {
                try (OutputStream os = new ParcelFileDescriptor.AutoCloseOutputStream(pipe[1])) {
                    os.write(pcm);
                    os.write(new byte[RATE * 2]); // one second of silence so it knows the speech ended
                } catch (IOException ignored) {
                }
            }).start();
            main.postDelayed(() -> {
                if (done[0]) return;
                done[0] = true;
                JSObject r = new JSObject();
                r.put("texts", new JSArray());
                r.put("error", "timeout");
                call.resolve(r);
                try { sr.cancel(); } catch (Exception ignored) { }
                finish.run();
            }, 7000);
        } catch (Exception e) {
            if (!done[0]) {
                done[0] = true;
                call.reject("Voice command failed: " + e.getMessage());
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        stopListening = true;
        if (tts != null) tts.shutdown();
        if (session != null) session.release();
        super.handleOnDestroy();
    }
}
