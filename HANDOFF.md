# Vayeshev Leining Trainer: Rebuild Handoff

Written for Claude Code. Michael Danziger is the owner and the only user.
Repository: `craftlinecabinet-bit/vayeshev-leining` (public). The current website is at https://craftlinecabinet-bit.github.io/vayeshev-leining/

---

## 0. The short version

Michael has to lein **Parshas Vayeshev on Shabbos Chanukah, December 5, 2026**: the seven aliyos (Bereishis 37:1–40:23), plus the maftir from the second sefer (Bamidbar 7:1–17). He reads Ashkenazi, yeshivish havara. He needs a phone app that does three things:

1. **Shows him the leining** pasuk by pasuk, with an easy index, and lets him turn the trop and vowels on and off **for each pasuk separately**.
2. **Listens to him lein through the microphone and tells him exactly which words he got wrong**, naming the trop on each one. He does not need to hear how it sounds; he knows that from looking. He needs the app to hear him and judge him.
3. **Drills him hands-free in the car**: the app plays a cue, he leins, it tells him what was off, and it moves on, ordered by spaced repetition so he retains the most.

A first version was built in a chat session. Its **data is good and should be reused** (see section 5). **The app itself is being rebuilt from scratch.** On Michael's phone the audio never played, the tests didn't work, there was no index, the trop could only be hidden for everything at once, and the installed app couldn't be found.

**Today is Sunday, November 29, 2026.** The leining is in six days. Section 12 sets the build order: a working core on his phone by Monday night, the microphone and car features by Wednesday night, and **no changes after Thursday night**.

---

## 1. Working with Michael (read before you message him)

- He is a CFO, not a programmer. Write to him in **plain, everyday English**, in connected sentences, with no technical terms. If a term can't be avoided, explain it in a few words the first time.
- Anything he has to do on his phone or computer goes in **numbered steps**, each one a single tap or action, naming the exact button text he will see.
- His phone is an **Android phone using Chrome**. His computer is Windows (named `mdstudio2`). His car is a **Tesla**. Teslas don't run Android Auto, so "car mode" means the phone sits in a mount with the screen on, connected to the car over Bluetooth for sound.
- He likes to state his own design before something is built. Before you write code, send him one short message summarizing the plan in section 3 and the screen list in section 7, and ask whether anything should change. The deadline is tight, so keep it to one round.
- **Never tell him something works until it has been checked on his actual phone.** After each delivery, give him a 5-minute checklist (taken from section 11) and ask him to send a screenshot of the Diagnostics screen if anything fails.
- After each delivery, give him a short plain narrative of what changed and why, not a list of files.
- He said "testing's not working" without detail. When you first talk to him, ask which part he meant: the quiz questions, or the record-yourself-and-check part.

---

## 2. What went wrong in version 1 (do not repeat)

1. **It was never tested on a real Android phone, or with the real recordings.** All testing was in a desktop browser with fake audio. This was the root failure. In this rebuild, the first thing that goes onto his phone is a nearly empty app that proves install, playback and microphone work (section 12, step 0).
2. **Recordings were loaded by hand and lined up by guesswork on the phone.** Michael had to download seven MP3s, then pick them in the app, and the app guessed where each pasuk starts. Rishon opens with a spoken announcement ("This week's leining is Parshas Vayeshev…"), which threw the guess off. In this rebuild, pasuk times are worked out once on his computer, **checked by ear**, and shipped inside the app (section 6).
3. **It decoded whole recordings into memory** (hundreds of megabytes), which can make a phone fail silently. Play from the file and seek; never hold whole decoded recordings in memory.
4. **There were two copies of the app.** One was inside the Claude app, one at the website, each with its own storage, so loading recordings in one didn't help the other. In this rebuild there is one app, the Android app (section 3).
5. **The "installed" web app couldn't be found** on his phone. A real Android app (an installed app file, called an APK) shows up in the app drawer like any other app.
6. **There was nothing to look at when things broke.** Add a Diagnostics screen (section 7.12).
7. **In the car, opening the microphone grabbed the Tesla's own Bluetooth microphone.** That switched the car into phone-call mode and cut off the app's sound each time. A later fix (in the live `index.html`, November 25) picked the phone's own microphone and waited for the car to switch back. In the rebuild, avoid the problem from the start (sections 9.1 and 10).
8. **The trop and vowels could only be hidden globally,** and there was **no pasuk index** or "now playing" indicator. These are core requirements now (sections 7.2–7.4).
9. **The tune check gave one score for the whole pasuk at first.** Michael wants **each wrong word named, with its trop, and highlighted** (section 9).

---

## 3. Platform: one codebase, built into a real Android app

**Recommendation:** write the app as a web app (HTML, CSS, TypeScript), and package it as an **Android app with Capacitor**. Build the installable app file (APK) automatically with **GitHub Actions** and publish it on the repository's **Releases** page. Michael installs it from a link on his phone. Keep the same code deployed to the GitHub Pages link as a backup and for testing on a computer.

Why a real Android app and not just a website:
- **It shows up in the app drawer** under its name, with its icon.
- **One-tap download of the recordings.** The app's built-in internet access isn't subject to the website rules that block one site from downloading another site's files (CORS).
- **Control over the microphone.** In the car it must use the **phone's own microphone** while sound keeps playing through the car as music. It must not switch the Tesla into phone-call mode. A website can't control this reliably; a native recorder can.
- **Reliable storage** for the recordings and his progress.
- **Keeps the screen awake**, and can later answer the **steering-wheel buttons** and keep running with the screen off.

### Step 0 checks (do these first, about an hour)
1. **Recordings reachable:** fetch `https://torahcdn.net/tdn/1005617.mp3` from his computer. Confirm it downloads and is an MP3. Note whether the response includes an `Access-Control-Allow-Origin` header; it matters only for the website backup.
2. **Build pipeline:** set up the Capacitor Android project and a GitHub Actions workflow that builds a signed APK on every push to `main` and attaches it to a GitHub Release (one rolling "latest" release is fine).
3. **Signing key: critical.** Generate **one** release signing key, store it as a GitHub Actions secret, and use it for every build. If the key changes between builds, Android refuses to install the update over the old app ("App not installed"). Never use a throwaway debug key that changes per build.
4. **A hello-world APK on his phone** that plays one pasuk from the downloaded recording and records 3 seconds of his voice and plays it back. Do not start the real features until he confirms this works on his phone.

### Installing on his phone (put this in plain steps for him)
1. On the phone, open the link to the latest release, tap the `.apk` file, and tap **Download**.
2. Open it. If Android asks, allow **Install unknown apps** for Chrome. If Google Play Protect warns about an unrecognized app, tap **More details**, then **Install anyway**.
3. The app appears in the app drawer as **Vayeshev**. Press and hold it to drag it to the home screen.
4. Updates: download and install the new APK the same way. It installs over the old one and keeps his progress, as long as the signing key never changes.

The app id should be something like `com.craftline.vayeshev`, the display name **Vayeshev**, and the icon the existing one (`icon-512.png`: white וישב on deep blue `#1d4a87`).

---

## 4. The leining (scope)

| Aliyah | Range | Pesukim | Recording (Rabbi Chaim Fessel) |
|---|---|---|---|
| Rishon | Bereishis 37:1–11 | 11 | shiur 1005617 |
| Sheni | 37:12–22 | 11 | shiur 1005618 |
| Shlishi | 37:23–36 | 14 | shiur 1005619 |
| Revi'i | 38:1–30 | 30 | shiur 1005620 |
| Chamishi | 39:1–6 | 6 | shiur 1005621 |
| Shishi | 39:7–23 | 17 | shiur 1005622 |
| Shevi'i | 40:1–23 | 23 | shiur 1005623 |
| Maftir (Chanukah, first day) | Bamidbar 7:1–17, from the second sefer | 17 | **no Fessel recording** (see 6.6) |

That is 129 pesukim and 1,537 words. Shiur pages: `https://www.torahdownloads.com/shiur-<id>.html`. Direct MP3: `https://torahcdn.net/tdn/<id>.mp3`. Shiurim 1005617, 1005618 and 1005623 have been confirmed as Fessel's Vayeishev aliyos 1, 2 and 7. Confirm the others by their page titles before use.

Special things in this leining that the app must call out:
- **Shalsheles** on וַיְמָאֵן (39:8), the only one in the parsha.
- **Kri/ksiv** at 39:20: the scroll has אסורי; you read אֲסִירֵי.
- **הוא read "hi"** 7 times (Tamar or Bas Shua), marked `hv` in the data.
- **Divine names**, 16 words marked `dv`. Never quiz how to pronounce them; show them, read as in davening.
- **Munach legarmeh** (13) and **paseq** lines (2).
- **Petucha/setuma** section breaks, marked per pasuk.
- **53 look-alike word groups**: same letters in the scroll, different vowels, such as אחיו echov vs ochiv, אֶת vs אֵת, הוּא vs הִוא.

---

## 5. Data you already have (reuse it; don't regenerate it)

All of this is in `data/`.

### 5.1 `data/data.json`: the text, fully analyzed
Built from **Miqra according to the Masorah** (MAM), a careful edition based on the Aleppo Codex, and from **Phonetic MAM**, which gives stress, vocal sheva and an Ashkenazic transliteration. `tools/build_data.py` cross-checks the letters of every word between the two sources: **0 mismatches**. For 10 words the sheva rule couldn't be confirmed; those words simply have no sheva quiz.

```
{
  meta: {
    aliyos: [{ n: 1..8, name, heb, book, from: "37:1", to: "37:11" }],
    trop:   { <code>: { name: "Tipcha", heb: "טִפְחָא", lvl } }
            // lvl: 0 sof pasuk, 1 esnachta, 2 strong pause, 3 middle, 4 small, 9 connector
  },
  verses: [ // 129 items, in reading order; a verse's index (0–128) is its id
    { b: "G" | "N",   // Bereishis or Bamidbar
      c, v,           // chapter, verse
      a: 1..8,        // aliyah
      brk: null | "P" | "S",   // petucha or setuma after this pasuk
      w: [ {          // words in order
        p:  pointed text with nikkud and trop (the last word ends with ׃)
        s:  the scroll letters only (for kri/ksiv this is the written form)
        t:  trop code (see meta.trop); the last word is always "sof_pasuk"
        tr: transliteration: syllables split by "·", "*" before the stressed syllable,
            "-" between maqaf-joined parts, "ᵉ" marks a said sheva, "o" = kamatz, "ō" = cholam
        st: stress position counted from the end of the last part: 0 = milra, 1 = mil'eil
        ns: number of syllables in the last part
        sh: [[part, letterIndex, 1 said | 0 silent, ruleCode]]  (each sheva and why)
        dx: plausible WRONG vocalizations, for multiple-choice answers (already filtered)
        dv: 1 = divine name   hv: 1 = written הוא, read "hi"   kk: 1 = kri/ksiv
        lg: 1 = munach legarmeh   pq: 1 = paseq line after the word
      } ] } ],
  traps: [ { sk: scroll letters, k: "vowel" | "dagesh",
             f: [ { n: pointed form, at: [[verseIndex, wordIndex, partIndex], ...] } ] } ]
}
```
Strip trop for a "no trop" view: remove U+0591–U+05AF, U+05BD, U+05C0, U+05C3. Strip vowels for a "no vowels" view: remove U+05B0–U+05BC, U+05C1, U+05C2, U+05C7, keeping the trop.

### 5.2 `data/content.json`: written explanations (original to this project)
Reuse as-is: what each trop does and where it sits (`trop_role`, `trop_position`, `trop_glyph`), which trop get confused with which (`trop_confusable_with`, used for wrong answers), vowel and letter names, sheva-rule explanations, a note for each look-alike group (`lookalike_notes`), one-line English story markers through the parsha (`story_markers`), and the Fessel shiur ids.

### 5.3 Font
`data/Taamey_D.woff2` renders every trop mark correctly on Android. Use it for pointed text. For bare scroll letters, a bold serif such as Frank Ruhl Libre looks right. The license is GPL with a font-embedding exception (`FONT-NOTICE.txt`).

### 5.4 Rebuilding the data (only if needed)
`tools/build_data.py` reads the MAM-basics project (`github.com/bdenckla/MAM-basics`): `MAM-for-Sefaria/csv/{Genesis,Numbers}.csv` and `Phonetic-MAM/data/{A1-Genesis,A4-Numbers}.json`. Edit the `SRC` path at the top before running.

### 5.5 Licenses (must keep)
The text and derived data are **CC BY-SA 4.0**: credit "Miqra according to the Masorah (Hebrew Wikisource)" and "Phonetic MAM (MAM-basics)" on an About screen. The recordings are Rabbi Fessel's: **do not commit the MP3s to this public repository**. The app downloads them to the phone; only timing data goes in the repo.

### 5.6 The old app
`legacy/` has version 1's code. Useful pieces to port: the quiz generators (which word to ask about, how wrong answers are chosen), `explainDiff` (explains a wrong vowel in plain words), the tikkun display modes, and the trop colors by level. Don't port its audio code or its alignment approach.

---

## 6. Rabbi Fessel's recordings: the answer key

### 6.1 Work out the timings once, on Michael's computer
1. Download the seven MP3s to a local, git-ignored folder.
2. For each aliyah, find where **each pasuk starts and ends**. Detect and skip any spoken announcement at the start (Rishon definitely has one) and any closing words. Line up the 129 known pesukim against the pauses. Syllable counts and the size of each stop help: Fessel breathes longer at sof pasuk and esnachta.
3. Within each pasuk, estimate **where each word starts and ends**. These word times power the karaoke highlight and the word-by-word grading.
4. Save the result to `data/timings.json`:
```
{ "version": 1,
  "aliyos": { "1": { "shiur": 1005617, "duration": 123.4, "introEnd": 4.3,
                     "pesukim": [ { "vi": 0, "start": 4.3, "end": 15.9,
                                    "words": [[4.3, 5.0], [5.0, 5.8], ...],
                                    "checked": true } ] } } }
```

### 6.2 The Timing Checker (a small tool page; Michael uses it once)
A page on his computer showing each pasuk's text with buttons to **play its first 2 seconds** and **its last 2 seconds**, nudge buttons (−0.2 s / +0.2 s) for the start and the end, and a "Looks right" tick. Add a "tap along" mode for word boundaries in pesukim where the automatic word times look wrong. Plan for 15–20 minutes of his time. Commit the checked `timings.json`.

### 6.3 On the phone
- **Setup screen:** one button, **Download the recordings**, with a progress bar and the size. Save them to the app's own storage. Confirm each file's duration matches `timings.json` within 1 second. If it doesn't (the recording was replaced on the site), say so plainly and offer to re-time it automatically.
- **Playback:** play from the stored file and seek to the pasuk start. Stop **at the pasuk end** (accurate to under 0.1 s). Playing one word, a phrase, or the whole aliyah works the same way. Offer speeds of 1×, 0.85× and 0.7×, keeping the pitch.
- **Never decode a whole recording into memory.** For pitch analysis, decode only the slice needed (one pasuk), at 16 kHz mono.

### 6.4 Accuracy targets
Pasuk starts within 0.15 s of the true start; word starts within about 0.1 s for most words. Play a pasuk and you should hear its first word from the beginning, and nothing of the next pasuk.

### 6.5 Fallback
If timings for a recording can't be trusted, the pasuk view still works without audio, and the Diagnostics screen says why.

### 6.6 Maftir (no Fessel recording)
Add **Record a reference**. Someone (his rav, a friend, or Michael once he has it right) leins the maftir into the phone. The app finds the pasuk breaks (tap-along at "pasuk starts now" is acceptable) and uses that recording as the answer key, exactly like Fessel's. Until then, the maftir has text, quizzes and self-checking, but no tune grading. Also search TorahDownloads for a Shabbos Chanukah first-day **leining** (not the haftorah) by any yeshivish Ashkenazi baal korei. If one is found, use it with the same timing process.

---

## 7. Screens and features (the full specification)

Navigation: a bottom tab bar on the phone with **Today · Index · Practice · Car · More** (More holds Tikkun, Trop guide, Plan, Settings and Diagnostics). A **Now Playing bar** (7.4) sits above the tab bar whenever audio is playing or paused.

### 7.1 Today
- Days until the leining, today's goal ("Learn 37:23–36 and review 41 items"), and one big **Continue** button that drops him into the right next thing.
- When the next reviews are due ("Next reviews at 3:40 pm"). Short sessions spread through the day beat one long session.

### 7.2 Index (asked for by Michael)
- Every pasuk, grouped by aliyah. Each aliyah heading shows its name, range, and how well it's holding (a progress bar).
- Each row shows the reference (37:4), the **first three words** in Hebrew, a status (not started / learning / solid / number of trouble words), and a ▶ button.
- Tap a row to open the pasuk view. A search box finds a pasuk by reference ("39:8"), or by Hebrew letters.
- The pasuk that is currently playing is highlighted, and the list scrolls to it.

### 7.3 Pasuk view (the main screen)
- The pasuk in large text (at least 28 px on the phone), with a story marker line above it where one applies.
- **Toggles for this pasuk:** a small bar on the pasuk itself: **Trop** on/off, **Vowels** on/off, **Scroll** (bare letters). These change only this pasuk. A global default in Settings sets how each pasuk starts.
- **Peek:** press and hold anywhere on the pasuk to see it with all marks while you hold; let go and it hides again. Tap a single word to show that word's marks for 3 seconds. Peeks are counted and lower that pasuk's grade in practice.
- **Tap a word** (when not peeking) for a word sheet: the word pointed, its scroll letters, its trop with name and role, the stress (mil'eil or milra), which shevas are said, any look-alike note, and ▶ to play just that word from Fessel.
- Buttons: ▶ **Play pasuk**, ▶ **Play from here to the end of the aliyah**, **Lein it** (record and check, section 9), and previous/next pasuk arrows. A swipe left or right also moves between pesukim.
- **Karaoke:** while Fessel plays, the word being sung is highlighted.

### 7.4 Now Playing bar (global)
Shows the aliyah, reference and first words of the pasuk playing, with previous pasuk / play-pause / next pasuk buttons and the speed. Tap it to jump to that pasuk. It works the same on every screen.

### 7.5 Listen through an aliyah
Plays the whole aliyah pasuk by pasuk. The screen shows the current pasuk (with that pasuk's own trop/vowel toggles), scrolls along, and highlights the current word. An option pauses after each pasuk for him to repeat it ("Listen and repeat", with a pause of 1.0–1.8 times the pasuk length).

### 7.6 Lein it (record and check)
1. He taps **Lein it**. A short beep, and the app listens. It notices when he starts, and stops by itself after about 1.5 seconds of silence (or when he taps Done).
2. The app compares him to Fessel (section 9) and shows the pasuk with the **wrong words highlighted in red**. Under it is a list: each wrong word in Hebrew, which word it is ("word 5"), **the trop's name**, and what went off ("you went up where he goes down", "too short", "skipped").
3. ▶ next to each flagged word plays Fessel's version of that word in context (from the word before it to the next stop).
4. He can tap a highlighted word to unmark it ("I sang that right"). He can also mark other words he knows he got wrong, such as a vowel; the app can't hear those.
5. **Try again** re-records. The result feeds the practice schedule: each flagged word becomes a trouble word that comes back more often.

### 7.7 Practice (quizzes, graded right or wrong)
Each question gets an immediate **✓ Right** or **✗ Not quite**, with a one- or two-line reason, then moves on. Question types, all generated from the data:
- **Read from the scroll:** show the bare scroll letters, he leins aloud, then either the microphone check (7.6) or a self-check where he taps the words he got wrong. Peeking at trop or vowels caps the grade.
- **Which trop** is on the highlighted word (four choices, the wrong ones drawn from easily confused trop).
- **How is this word vowelled** (the right form plus three from `dx`), with an explanation of the vowel difference.
- **Where is the stress:** mil'eil or milra, shown as transliterations.
- **Sheva:** is this sheva said or silent, with the rule.
- **Tune pattern:** which trop sequence is this phrase (such as Mercha → Tipcha → Sof Pasuk).
- **What comes next:** the end of one pasuk, and choices for how the next begins. **Aliyah boundaries:** "Sheni ends here. How does Shlishi begin?"
- **Look-alikes:** the scroll shows אחיו; how is it read *here*? Explained with the note from `content.json`.
- **Specials:** the Shalsheles, the kri/ksiv, the seven הוא read as "hi".
- **Trouble words:** words he missed come back in any of these forms.

### 7.8 Car mode
See section 10.

### 7.9 Tikkun
A whole aliyah on one scrolling page. **Every pasuk has its own trop/vowel/scroll toggles and press-and-hold peek, as in 7.3**, plus global buttons for All marks / No trop / No vowels / Scroll. Optional overlays: trop names under each word, colors by trop level, transliteration. Section breaks (petucha/setuma) are shown. A **Rehearsal** mode lets him (or someone following along) tap each mistake during a full run-through; tapped words become trouble words.

### 7.10 Trop guide
Each trop that appears in the leining, grouped by strength (big stops, strong, middle, small, connectors): its mark, name, how many times it appears, where it sits on the word, what it does, and a link to its first occurrence. Add a "Watch for these" box: the Shalsheles, the kri/ksiv, the "hi" words, אחיו, and the rare trop.

### 7.11 Plan and progress
- **Automatic plan:** spread the not-yet-learned pesukim over the days left, leaving **Friday Dec 4 for a full rehearsal and no new material**. If he gets ahead or falls behind, the plan adjusts.
- Mastery per aliyah, the trouble-word list (tap one to open it), and right/wrong counts per day.
- **Export / import progress** as text, for backup.

### 7.12 Diagnostics (essential)
In plain words: each recording (downloaded or not, its duration, whether it matches the timings); microphone permission; the current sound output (phone speaker, Bluetooth, headphones); storage used; app version; and the last 20 errors with times. A **Copy report** button. When he says "it doesn't work," you ask for this screen.

### 7.13 Settings
- **Cholam pronunciation** for transliterations: "oy", "ey", or "o". Ask him on first launch.
- Default display for each pasuk (all marks / no trop / scroll), trop colors, trop names under words.
- Playback speed, the repeat-pause length in car mode, spoken prompts on/off and voice speed.
- Reset progress (with a confirmation step).

---

## 8. The practice engine (making memory stick)

The method combines **testing before re-reading** (pulling an answer out of memory is what strengthens it), **spacing** (bring an item back just as it's starting to fade), **interleaving** (mix pesukim and question types instead of drilling one thing), **fading cues** (full marks → no trop → bare scroll), and **chunking** by the trop's own phrases (the halves split by esnachta, the segments ended by zakef).

**Items.** For each pasuk: read-from-scroll, trop, vowels, stress, sheva, tune pattern, what-comes-next / aliyah boundary, and lein-it (microphone). Look-alike groups and the specials are separate items. Each missed word creates a word-level trouble item.

**Scheduling** (an SM-2-style spacing schedule, squeezed to fit the deadline):
- Wrong → back in 1–2 minutes, then the item has to be gotten right twice before it spaces out again.
- First right → about 10 minutes; second → about 1 hour; then about 6 hours or the next day. After that the gap grows by the item's ease (start at 2.3, kept between 1.3 and 3.0). A fast correct answer grows it more; a hesitant or peeked answer grows it less.
- Add ±10% random jitter so items don't cluster.
- **Deadline cap:** no item may be scheduled past **Friday Dec 4 at about 11 am**, so every item gets a final review before Shabbos.

**Choosing the next question:** from the due items, choose by weighted random. The weight rises with how overdue the item is, how often it's been missed, and its type (read-from-scroll, trouble words and specials weigh more). **Never** use the same pasuk twice within two questions, and avoid the same question type twice in a row. Introduce a new pasuk only when one or no items are due, or after about 8 reviews.

**New pasuk flow:** the story line, then the pasuk with all marks (with ▶ Fessel), then trop hidden, then bare scroll, then **I've got it, test me**. The first test comes within about 30 seconds.

---

## 9. Word-by-word tune checking (the microphone)

**Goal:** after he leins a pasuk, name each word where his tune went off, with its trop. Highlight those words. Don't give one vague score.

### 9.1 Recording
- In the Android app, record with the native recorder from the **phone's built-in microphone** (on Android, `AudioSource.MIC`), mono, 16 kHz or higher. Do **not** use call-style processing: no echo cancellation, no automatic gain control, no noise suppression. Those distort pitch and can switch Bluetooth into call mode. Prompts and Fessel's audio never play **while** recording, so echo cancellation isn't needed.
- Detect the start of singing and the end of the turn: measure the noise floor in the half second before the beep; start when the level rises clearly above it; stop after about 1.5 seconds of silence once singing has begun, or at 2× Fessel's pasuk length.

### 9.2 Analysis
1. **Features every 10 ms**, for both Fessel's pasuk slice and his recording: pitch (YIN or McLeod method, 70–450 Hz, with octave-jump correction), loudness, and 13 MFCCs (a standard description of the sound's color, which is good for lining two recordings up in time).
2. **Normalize:** convert pitch to semitones relative to each singer's own median, so his key doesn't matter. Normalize the MFCCs per recording, so the voice difference matters less.
3. **Line the two recordings up in time** with dynamic time warping on a combined distance: MFCCs to follow the words, plus the change in pitch to follow the melody. Use a band of about 12% of the length, and a **penalty for stretching time** (about 0.6 per step). Version 1's tests showed the penalty is essential: without it, a wrong note slides onto a neighboring word and hides (17 of 24 caught without it, 24 of 24 with it).
4. **Map Fessel's word boundaries** (from `timings.json`) through the alignment onto his recording.
5. **Score each word:** melody difference (the rise-and-fall shape compared after alignment), length (his word's length against Fessel's, adjusted for his overall speed), and presence (was the word sung at all?).
6. **Flag** a word when its melody difference is well above that reading's own typical level (at least 1.5× the median word, and above a floor), or the word is missing, or its length is far off. Flag at most 3 words per pasuk, worst first.
7. **Calibrate to his voice:** on first use, he leins 3 pesukim he knows well. Set the thresholds from how much his correct readings naturally vary, and refine them whenever he unmarks a word as "I sang that right."

### 9.3 What it can and can't hear (tell him plainly)
- **It can catch:** a wrong trop melody on a word, a word held much too short or long, a skipped or added word, and losing the tune of a phrase.
- **It can't reliably catch:** a wrong vowel or consonant (patach for kamatz, a missed dagesh) or misplaced stress. Speech recognition can't judge chanted Ashkenazi Hebrew closely enough. Those stay covered by the quizzes and by his own marking. An optional later experiment: compare the sound color of each word after normalizing for the voice, labeled "sounded different here", off by default.
- Version 1's results on synthetic recordings, to set expectations: with one word sung wrong, it caught the right word 23 times out of 24, with 2 extra neighboring words flagged; correct readings gave no false alarms (0 out of 24). **Real voices haven't been tested yet.** Test with Michael early.

---

## 10. Car mode

**The setting:** the phone in a mount, screen on, charging, connected to the Tesla by Bluetooth. Sound plays through the car speakers as media. The phone's own microphone listens. He never needs to look at or touch the screen once it starts.

**Start:** one big **Start** button before he drives. Choose a mode: **Test me** (the default), **Listen and repeat**, or **Trouble words only**. Optionally limit it to one aliyah.

**The Test me loop:**
1. Pick the next pasuk with the same scheduler as Practice.
2. Say it in English with text-to-speech, briefly: "Sheni, pasuk four."
3. **Cue:** play the last 2–3 seconds of the previous pasuk from Fessel. For the first pasuk of an aliyah, just the announcement.
4. A high beep, then listen (9.1). A low beep when it hears him finish.
5. Check (9.2).
6. **If clean:** say "Good," and go on.
7. **If words were off:** say "Off on the fourth word," then **play Fessel singing that word in context**. Then say "Again," beep, and listen to him re-lein the phrase (or the whole pasuk; a setting). Re-check. Allow up to 2 retries, then go on and mark it as a miss.
8. After each result, give a 2.5-second window for voice commands: "again", "next", "play it", "stop". The steering-wheel next/previous buttons also mean next and again. Voice commands are a nice-to-have; the loop must work fully without them.

**Listen and repeat:** play the pasuk, pause about 1.25× its length for him to repeat, and play new or weak pesukim twice.

**Must-haves:**
- **Audio routing:** sound stays on the car's media audio, and recording uses the phone's microphone. **The car must never switch into a phone call.** Test this in his Tesla specifically. If any step triggers call mode, find out which and avoid it.
- **Keep the screen awake** while car mode runs.
- **Interruptions:** if navigation speaks or a call comes in, pause, then resume where it was.
- **The screen** shows large text of the current pasuk and the result, readable by a passenger. Nothing on it requires reading while driving.

**Sound check (keep this from version 1):** a button in Car mode, run once in the car on Bluetooth. It plays each kind of sound the app makes (spoken prompt, beep, Fessel's audio, his own voice played back) one at a time, says the step number out loud, and records which ones he heard through the car speakers. Show the result on the Diagnostics screen.

**Later (only if time allows):** keep running with the screen off (an Android foreground service), and proper steering-wheel button handling (an Android media session).

---

## 11. Acceptance tests (on Michael's phone, with the real recordings)

Each one passes or fails. Give him the relevant ones as a checklist after each delivery.

1. The app installs from the Releases link and appears in the app drawer as **Vayeshev** with the blue וישב icon.
2. **Download the recordings** finishes, and Diagnostics shows all 7 recordings with matching durations.
3. In Rishon, ▶ on 37:1 starts at the first word of the pasuk, after the spoken announcement, and stops at the end of 37:1. Spot-check 3 pesukim in each aliyah.
4. The Index shows all 129 pesukim. While audio plays, the playing pasuk is highlighted and the Now Playing bar shows it.
5. On one pasuk, turn the trop off. The pasuk before and after are unaffected. Press and hold to peek; let go and it hides.
6. Tapping a word shows its sheet, and ▶ there plays just that word.
7. Practice: answer 20 questions. Each one is graded right or wrong with a reason, no pasuk comes up twice in a row, and a missed item returns within about 2 minutes.
8. Lein it: lein 37:1 correctly and get no flags (or one at most). Deliberately sing one word to the wrong trop, and that word is highlighted with its trop named.
9. With Bluetooth connected to the car, Lein it records and the car stays in media mode, not phone-call mode.
10. Car mode runs 10 pesukim in a row without a touch, with the screen staying on.
11. Close the app fully and reopen it: progress and recordings are still there.
12. Turn on airplane mode: everything except downloading still works.
13. Diagnostics → Copy report works.

---

## 12. Build order and deadlines

- **Step 0, Sunday:** the checks in section 3, and a hello-world APK on his phone (install, play one pasuk, record and play back 3 seconds). Don't continue until he confirms it.
- **Phase 1, by Monday night (Nov 30):** the data loaded; timings worked out and checked with him using the Timing Checker; Today, Index, Pasuk view with per-pasuk toggles and peek, the word sheet, the Now Playing bar, Listen through an aliyah, Practice quizzes with the scheduler, Plan, and Diagnostics. Acceptance tests 1–7 and 11–13.
- **Phase 2, by Wednesday night (Dec 2):** Lein it with word-by-word marking and calibration; Car mode; Record a reference for the maftir. Tests 8–10, including a real drive.
- **Phase 3, Thursday (Dec 3), only if Phases 1 and 2 pass:** screen-off running, steering-wheel buttons, voice commands, polish.
- **Thursday night: freeze.** No changes on Friday except fixing something broken, and nothing on Shabbos. Friday is for his full rehearsal.

If Phase 2 runs late, Phase 1 alone still gives him a working way to learn and test. Keep it stable.

---

## 13. Repository layout

```
HANDOFF.md            this document
CLAUDE.md             short working rules (read first)
data/
  data.json           the text, analyzed (section 5.1)
  content.json        written explanations (5.2)
  timings.json        pasuk and word times (6.1), to be created
  Taamey_D.woff2, FONT-NOTICE.txt
tools/
  build_data.py       rebuilds data.json from MAM (5.4)
legacy/               version 1 code, for reference only (5.6); index-final.html includes the Nov 25 Bluetooth fix
index.html etc.       the current live website (version 1); replace when the new web build is ready
```
Keep downloaded MP3s out of the repository (add them to `.gitignore`).

---

## 14. Credits

- Hebrew text: Miqra according to the Masorah (Hebrew Wikisource), CC BY-SA 4.0.
- Stress, sheva and transliteration: Phonetic MAM (MAM-basics, Ben Denckla), CC BY-SA 4.0.
- Font: Taamey D, GPL with font-embedding exception.
- Recordings: Rabbi Chaim Fessel, via TorahDownloads. They are downloaded by the app on the phone, not redistributed.
