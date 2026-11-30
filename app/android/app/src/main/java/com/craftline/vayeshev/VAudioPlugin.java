package com.craftline.vayeshev;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaMetadataRetriever;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.media.PlaybackParams;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.WindowManager;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.List;

/**
 * The app's sound layer, done natively so that:
 *  - recordings are downloaded straight to the phone (no website download rules),
 *  - playback runs from the stored file as ordinary media audio (car speakers over Bluetooth)
 *    and stops at a given time,
 *  - recording uses the phone's own microphone with no call-style processing, so a Bluetooth
 *    car never switches into phone-call mode.
 */
@CapacitorPlugin(
    name = "VAudio",
    permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone") }
)
public class VAudioPlugin extends Plugin {

    private final Handler main = new Handler(Looper.getMainLooper());
    private MediaPlayer player;
    private String loadedPath;
    private double stopAt = -1;
    private Runnable ticker;
    private Runnable seekFallback;
    private AudioFocusRequest focusRequest;

    // ---------- files ----------

    private File audioDir() {
        File d = new File(getContext().getFilesDir(), "audio");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    private JSObject fileInfoObj(File f) {
        JSObject o = new JSObject();
        o.put("name", f.getName());
        o.put("path", f.getAbsolutePath());
        o.put("exists", f.exists());
        if (f.exists()) {
            o.put("bytes", f.length());
            MediaMetadataRetriever mmr = new MediaMetadataRetriever();
            try {
                mmr.setDataSource(f.getAbsolutePath());
                String d = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
                if (d != null) o.put("duration", Long.parseLong(d) / 1000.0);
            } catch (Exception e) {
                o.put("durationError", String.valueOf(e.getMessage()));
            } finally {
                try {
                    mmr.release();
                } catch (Exception ignored) {
                }
            }
        }
        return o;
    }

    @PluginMethod
    public void fileInfo(PluginCall call) {
        String name = call.getString("name");
        if (name == null) {
            call.reject("name is required");
            return;
        }
        call.resolve(fileInfoObj(new File(audioDir(), name)));
    }

    @PluginMethod
    public void download(PluginCall call) {
        final String url = call.getString("url");
        final String name = call.getString("name");
        if (url == null || name == null) {
            call.reject("url and name are required");
            return;
        }
        new Thread(() -> {
            File dir = audioDir();
            File tmp = new File(dir, name + ".part");
            File out = new File(dir, name);
            HttpURLConnection conn = null;
            try {
                conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(30000);
                conn.setInstanceFollowRedirects(true);
                int code = conn.getResponseCode();
                if (code != 200) throw new IOException("the server answered " + code);
                long total = conn.getContentLengthLong();
                long got = 0;
                try (InputStream in = new BufferedInputStream(conn.getInputStream());
                     OutputStream os = new FileOutputStream(tmp)) {
                    byte[] buf = new byte[65536];
                    long lastEmit = 0;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        os.write(buf, 0, n);
                        got += n;
                        long now = SystemClock.uptimeMillis();
                        if (now - lastEmit > 150) {
                            lastEmit = now;
                            JSObject p = new JSObject();
                            p.put("name", name);
                            p.put("received", got);
                            p.put("total", total);
                            notifyListeners("downloadProgress", p);
                        }
                    }
                }
                if (total > 0 && got != total) throw new IOException("only " + got + " of " + total + " bytes arrived");
                if (out.exists() && !out.delete()) throw new IOException("could not replace the old file");
                if (!tmp.renameTo(out)) throw new IOException("could not save the file");
                call.resolve(fileInfoObj(out));
            } catch (Exception e) {
                tmp.delete();
                call.reject("Download failed: " + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    // ---------- playback ----------

    private AudioAttributes mediaAttrs() {
        return new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
            .build();
    }

    private AudioManager audioManager() {
        return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
    }

    private void ensureLoaded(String path, boolean reload) throws IOException {
        if (!reload && player != null && path.equals(loadedPath)) return;
        if (player != null) {
            player.release();
            player = null;
            loadedPath = null;
        }
        MediaPlayer mp = new MediaPlayer();
        mp.setAudioAttributes(mediaAttrs());
        mp.setDataSource(path);
        mp.prepare();
        mp.setOnCompletionListener(p -> {
            stopTicker();
            emitEnded();
        });
        mp.setOnErrorListener((p, what, extra) -> {
            stopTicker();
            JSObject e = new JSObject();
            e.put("message", "The player stopped with error " + what + "/" + extra);
            notifyListeners("playerError", e);
            return true;
        });
        player = mp;
        loadedPath = path;
    }

    private void requestFocus() {
        AudioManager am = audioManager();
        if (Build.VERSION.SDK_INT >= 26) {
            if (focusRequest == null) {
                focusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(mediaAttrs())
                    .setOnAudioFocusChangeListener(change -> {
                        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                            main.post(this::pauseInternal);
                        }
                    })
                    .build();
            }
            am.requestAudioFocus(focusRequest);
        }
    }

    private void abandonFocus() {
        if (Build.VERSION.SDK_INT >= 26 && focusRequest != null) audioManager().abandonAudioFocusRequest(focusRequest);
    }

    private void emitEnded() {
        JSObject e = new JSObject();
        e.put("pos", player != null ? player.getCurrentPosition() / 1000.0 : 0);
        notifyListeners("ended", e);
        abandonFocus();
    }

    private void stopTicker() {
        if (ticker != null) main.removeCallbacks(ticker);
        ticker = null;
        if (seekFallback != null) main.removeCallbacks(seekFallback);
        seekFallback = null;
    }

    private void startTicker() {
        stopTicker();
        final int[] count = { 0 };
        ticker = new Runnable() {
            @Override
            public void run() {
                if (player == null) return;
                double pos = player.getCurrentPosition() / 1000.0;
                if (stopAt > 0 && pos >= stopAt) {
                    player.pause();
                    stopTicker();
                    emitEnded();
                    return;
                }
                if (count[0]++ % 3 == 0) {
                    JSObject p = new JSObject();
                    p.put("pos", pos);
                    notifyListeners("position", p);
                }
                main.postDelayed(this, 15);
            }
        };
        main.post(ticker);
    }

    private void startNow(float speed) {
        if (player == null) return;
        if (seekFallback != null) main.removeCallbacks(seekFallback);
        seekFallback = null;
        player.setOnSeekCompleteListener(null);
        requestFocus();
        player.start();
        if (Build.VERSION.SDK_INT >= 23) {
            try {
                PlaybackParams pp = player.getPlaybackParams();
                pp.setSpeed(speed);
                pp.setPitch(1f);
                player.setPlaybackParams(pp);
            } catch (Exception ignored) {
            }
        }
        startTicker();
    }

    private void pauseInternal() {
        if (player != null && player.isPlaying()) player.pause();
        stopTicker();
    }

    @PluginMethod
    public void play(PluginCall call) {
        final String path = call.getString("path");
        final double from = call.getDouble("from", 0.0);
        final double to = call.getDouble("to", -1.0);
        final float speed = call.getFloat("speed", 1.0f);
        final boolean reload = Boolean.TRUE.equals(call.getBoolean("reload", false));
        if (path == null) {
            call.reject("path is required");
            return;
        }
        main.post(() -> {
            try {
                pauseInternal();
                ensureLoaded(path, reload);
                stopAt = to;
                int fromMs = (int) Math.round(from * 1000);
                player.setOnSeekCompleteListener(mp -> startNow(speed));
                seekFallback = () -> startNow(speed);
                main.postDelayed(seekFallback, 1500);
                if (Build.VERSION.SDK_INT >= 26) player.seekTo(fromMs, MediaPlayer.SEEK_CLOSEST);
                else player.seekTo(fromMs);
                JSObject r = new JSObject();
                r.put("duration", player.getDuration() / 1000.0);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Could not play: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            pauseInternal();
            abandonFocus();
            call.resolve();
        });
    }

    // ---------- recording ----------

    @PluginMethod
    public void record(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "micPermsCallback");
            return;
        }
        doRecord(call);
    }

    @PermissionCallback
    private void micPermsCallback(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) doRecord(call);
        else call.reject("The microphone permission was not given");
    }

    private AudioDeviceInfo findBuiltinMic() {
        for (AudioDeviceInfo d : audioManager().getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            if (d.getType() == AudioDeviceInfo.TYPE_BUILTIN_MIC) return d;
        }
        return null;
    }

    @SuppressLint("MissingPermission")
    private void doRecord(final PluginCall call) {
        final double seconds = Math.max(0.5, Math.min(60.0, call.getDouble("seconds", 3.0)));
        new Thread(() -> {
            final int rate = 16000;
            AudioRecord rec = null;
            String modeBefore = modeName(audioManager().getMode());
            try {
                int minBuf = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
                rec = new AudioRecord(MediaRecorder.AudioSource.MIC, rate, AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT, Math.max(minBuf * 4, rate));
                if (rec.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("the microphone could not start");
                AudioDeviceInfo builtin = findBuiltinMic();
                if (builtin != null) rec.setPreferredDevice(builtin);
                int total = (int) (rate * seconds);
                short[] pcm = new short[total];
                int got = 0;
                rec.startRecording();
                String modeDuring = modeName(audioManager().getMode());
                String micUsed = "unknown";
                while (got < total) {
                    int n = rec.read(pcm, got, Math.min(1600, total - got));
                    if (n < 0) throw new IllegalStateException("microphone read error " + n);
                    got += n;
                    if (got >= rate / 2 && "unknown".equals(micUsed)) {
                        AudioDeviceInfo d = rec.getRoutedDevice();
                        if (d != null) micUsed = deviceName(d);
                    }
                }
                rec.stop();
                double peak = 0, sum = 0;
                for (int i = 0; i < got; i++) {
                    double v = Math.abs(pcm[i]) / 32768.0;
                    if (v > peak) peak = v;
                    sum += v * v;
                }
                File cache = getContext().getCacheDir();
                File[] old = cache.listFiles((dir, n) -> n.startsWith("rec-") && n.endsWith(".wav"));
                if (old != null) for (File f : old) f.delete();
                File out = new File(cache, "rec-" + System.currentTimeMillis() + ".wav");
                writeWav(out, pcm, got, rate);
                JSObject r = new JSObject();
                r.put("path", out.getAbsolutePath());
                r.put("seconds", got / (double) rate);
                r.put("peak", peak);
                r.put("rms", Math.sqrt(sum / Math.max(1, got)));
                r.put("micUsed", micUsed);
                r.put("modeBefore", modeBefore);
                r.put("modeDuring", modeDuring);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Recording failed: " + e.getMessage());
            } finally {
                if (rec != null) rec.release();
            }
        }).start();
    }

    private static void writeWav(File f, short[] pcm, int n, int rate) throws IOException {
        ByteBuffer b = ByteBuffer.allocate(44 + n * 2).order(ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes()).putInt(36 + n * 2).put("WAVE".getBytes());
        b.put("fmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 1)
            .putInt(rate).putInt(rate * 2).putShort((short) 2).putShort((short) 16);
        b.put("data".getBytes()).putInt(n * 2);
        for (int i = 0; i < n; i++) b.putShort(pcm[i]);
        try (FileOutputStream os = new FileOutputStream(f)) {
            os.write(b.array());
        }
    }

    // ---------- status, clipboard, screen ----------

    private static String modeName(int m) {
        switch (m) {
            case AudioManager.MODE_NORMAL: return "normal";
            case AudioManager.MODE_RINGTONE: return "ringing";
            case AudioManager.MODE_IN_CALL: return "phone call";
            case AudioManager.MODE_IN_COMMUNICATION: return "call mode (internet call)";
            default: return "mode " + m;
        }
    }

    private static String deviceName(AudioDeviceInfo d) {
        String n = d.getProductName() != null ? d.getProductName().toString() : "";
        switch (d.getType()) {
            case AudioDeviceInfo.TYPE_BUILTIN_SPEAKER: return "Phone speaker";
            case AudioDeviceInfo.TYPE_BUILTIN_EARPIECE: return "Phone earpiece";
            case AudioDeviceInfo.TYPE_BUILTIN_MIC: return "Phone's own microphone";
            case AudioDeviceInfo.TYPE_BLUETOOTH_A2DP: return "Bluetooth music: " + n;
            case AudioDeviceInfo.TYPE_BLUETOOTH_SCO: return "Bluetooth phone-call: " + n;
            case AudioDeviceInfo.TYPE_BLE_HEADSET: return "Bluetooth LE headset: " + n;
            case AudioDeviceInfo.TYPE_BLE_SPEAKER: return "Bluetooth LE speaker: " + n;
            case AudioDeviceInfo.TYPE_WIRED_HEADSET: return "Wired headset";
            case AudioDeviceInfo.TYPE_WIRED_HEADPHONES: return "Wired headphones";
            case AudioDeviceInfo.TYPE_USB_HEADSET: return "USB headset";
            case AudioDeviceInfo.TYPE_USB_DEVICE: return "USB audio: " + n;
            case AudioDeviceInfo.TYPE_TELEPHONY: return "Telephony";
            default: return "Other sound device (type " + d.getType() + ") " + n;
        }
    }

    @PluginMethod
    public void status(PluginCall call) {
        AudioManager am = audioManager();
        JSObject o = new JSObject();
        o.put("mode", modeName(am.getMode()));
        o.put("musicActive", am.isMusicActive());
        JSArray outs = new JSArray();
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) outs.put(deviceName(d));
        o.put("outputs", outs);
        JSArray ins = new JSArray();
        for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_INPUTS)) ins.put(deviceName(d));
        o.put("inputs", ins);
        if (Build.VERSION.SDK_INT >= 33) {
            JSArray route = new JSArray();
            List<AudioDeviceInfo> r = am.getAudioDevicesForAttributes(mediaAttrs());
            for (AudioDeviceInfo d : r) route.put(deviceName(d));
            o.put("mediaRoute", route);
        }
        if (Build.VERSION.SDK_INT >= 31) {
            AudioDeviceInfo c = am.getCommunicationDevice();
            if (c != null) o.put("communicationDevice", deviceName(c));
        }
        o.put("micPermission", getPermissionState("microphone").toString());
        try {
            PackageInfo pi = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            o.put("versionName", pi.versionName);
            o.put("versionCode", Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode);
        } catch (Exception ignored) {
        }
        o.put("android", Build.VERSION.RELEASE);
        o.put("model", Build.MANUFACTURER + " " + Build.MODEL);
        long bytes = 0;
        File[] files = audioDir().listFiles();
        if (files != null) for (File f : files) bytes += f.length();
        o.put("audioBytes", bytes);
        call.resolve(o);
    }

    @PluginMethod
    public void copyText(PluginCall call) {
        final String text = call.getString("text", "");
        main.post(() -> {
            ClipboardManager cm = (ClipboardManager) getContext().getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("Vayeshev report", text));
            call.resolve();
        });
    }

    @PluginMethod
    public void setKeepAwake(PluginCall call) {
        final boolean on = Boolean.TRUE.equals(call.getBoolean("on", true));
        main.post(() -> {
            if (getActivity() != null) {
                if (on) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        stopTicker();
        if (player != null) {
            player.release();
            player = null;
        }
        super.handleOnDestroy();
    }
}
