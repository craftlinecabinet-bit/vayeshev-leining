# Version 1 (for reference only)

`index-final.html` is the last published version, including a November 25 fix for the car's Bluetooth microphone (it picked the phone's own microphone and added a sound check). `app.js` and `shell.html` are the first version of the app, built in a chat session. `shell.html` is the page and its styles; the published page was the two combined.

Worth porting:
- The quiz generators: how a word is picked for each question type, and how wrong answers are chosen (`tropQuiz`, `havaraQuiz`, `stressQuiz`, `cardSheva`, `cardPattern`, `cardNext`, `cardLook`).
- `explainDiff`, which explains a wrong vowel or dagesh in plain words.
- The tikkun display modes, and the trop colors by level.
- The scheduler idea (`grade`, `pickCard`), though HANDOFF.md section 8 is the spec to follow.

Do not port:
- The audio code. It decoded whole recordings into memory, and the files were loaded by hand on the phone.
- `autoSync` and `refWordTimes`, which guessed pasuk and word times on the phone. Timings are now worked out once, checked by ear, and shipped (HANDOFF.md section 6).
- The installable-website approach. The rebuild is a real Android app.

What Michael reported on his phone: the audio didn't play, the tests didn't work, there was no pasuk index, the trop could only be hidden for everything at once, the installed app couldn't be found, and Rishon's spoken announcement threw off the pasuk timing.
