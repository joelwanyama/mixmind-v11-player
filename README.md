# MixMind local player — web assets

These are the exact **fourteen** web assets packaged inside the MixMind
Android player (`android/app/src/main/assets` in the MixMind repository,
branch `apk`). They are published here so the player can be opened in a
browser:

    https://joelwanyama.github.io/mixmind-v11-player/

The files are byte-identical to the APK payload — the same bytes are
verified before every publish, and the packaged copy inside the APK is
checked against these files by the build itself.

| file | role |
| --- | --- |
| `index.html` | the player: library, folders, queue, player sheet, controls |
| `globals.css` | the theme tokens and base styles |
| `canonical-ai-engine.js` | canonical transition engine (risk, duration, sequencing) |
| `canonical-join-planner.js` | sealed two-track join planning |
| `file-engine.js` | local DSP analysis (beat grid, key, sections, texture) |
| `mixmind-analysis-worker.js` | the analysis worker: the measuring, off the screen |
| `mixmind-bar-floor.js` | bar-aligned floor for unproven blends |
| `mixmind-everywhere.js` | offline engine bridge (harmonic score, fallback ladder) |
| `mixmind-flow-shuffle.js` | the planner of the shuffle: the order is worked out |
| `mixmind-master-fallback-selector.js` | the "unproven blend" choice |
| `mixmind-tempo-confidence.js` | the single tempo-confidence implementation |
| `decode-queue.js` | discovery-first decode/analysis queue |
| `mixmind-player-transformation/ui.css` | the second layer of the interface |
| `mixmind-player-transformation/ui.js` | the second layer of the interface |

The Android app is the product: it loads these files from the APK and talks
to them over the native bridge. In a browser the player opens, scans a
library, and plays, but it has no access to the device media store.

The repository keeps its old name so that the published address stays the
same; the contents are the current payload. The release this mirrors is
`MixMind-V19-release.apk`.

## V19

The videos still did not show on the phone after V18, and the reason was in
the question that was put to the media database:

* **The name of the file was asked for by the wrong name.** The question
  asked for `display_name`, which is not a column of the media database at
  all — the column has always been called `_display_name`, with the mark in
  front, and the phone refuses a question that names a column it does not
  have. Both questions were refused, because the plainer second question
  had the same wrong name in it, and the refusal was swallowed: a library
  that could not be read looked exactly like a phone with no videos on it.
  The questions ask for the column by the name it really has now. The
  songs were never affected, which is why the question for them has always
  asked for `_display_name`.
* **A recording the phone has not finished indexing is still a video.**
  The media database writes such a recording down with a length of zero,
  and every one of them was thrown away, so a phone full of recordings
  looked like a phone with no videos on it. The length is asked for from
  the file itself now, and a video the file will not talk about is kept
  rather than lost.
* **The permission for the videos reaches the phone.** The question was
  put from the thread the web layer calls on, and a question asked from
  there never reached the phone. The page asks for the songs and the
  videos together now, on the thread that owns the screen, and the app
  asks when it opens with the videos wanted and the phone has not allowed
  them yet.

Settings → Library folders: **Audio & music folders** and **Video folders**
are two lists that fold away and open on their own, so a long list of
music folders does not push the video folders out of sight. The list, its
summary and its own "show more" button are all still there; the separate
choices, the search and the batched application are untouched.

The music carries on in the background and comes back to the place the song
was at, as before.

## V18

Three things the owner found on the phone after V17 are repaired:

* **The videos really are read.** The question put to the media database
  had been copied from the songs and asked for columns of the audio table
  — `artist`, `album`, `album_id`, `is_music`, `is_podcast`,
  `is_audiobook` — that the video table does not have, so the question was
  refused and the refusal was swallowed. A library that could not be read
  looked exactly like a phone with no videos on it. The videos are read
  now, once, in one place, with the columns that belong to a video, read
  by name rather than by place, with a second and plainer question ready
  for a phone that refuses the first. When they still cannot be read, the
  library says so, in the place where the videos would be.
* **The permission for the videos is asked for where it can be heard.** It
  was asked for from the thread the web layer calls on, and a question
  asked from there never reached the phone. It is asked on the main thread
  now, and it may be asked again after it was refused.
* **The music carries on, and stays where it is.** Coming back to the app
  no longer takes the song back to the place the app was closed at. The
  place that was saved is the place the song was at when the app went
  away; the music carries on in the meantime, and the phone knows where
  the song is now. The saved place is only used when the phone has nothing
  at all.

The settings now say what they mean: **Audio & music folders** and **Video
folders**, each with a line of its own saying what it holds, each paged
apart, with the folders that are switched off at the top of their own
list, and one line that says how many folders there are and how many are
off.

## V17

Three faults the owner found on the phone after V16 are repaired:

* **The music carries on.** Coming back to the app after opening another
  app no longer puts the music back at the start of the song. The phone
  leaves the song alone when it is already playing, and the page never
  asks for the music to be started when the app comes back to the front.
* **The videos come in.** The videos are read on a permission of their own.
  The answer to that permission is now taken, the library is thrown away
  and read again, the page is told, and a failure to read the videos is
  said out loud instead of being swallowed. A video also has a number of
  its own, below zero, so a song and a video can never be the same item.
* **The music library in the settings is quick.** A switch that is pressed
  no longer draws the whole list again, it keeps the focus, and the list
  of folders is worked out once. The choice is sent to the phone in one
  piece, so the phone writes the list out once and not once for every
  folder in it.

The lag-free performance of V16 is preserved.

## V16

The ten faults the owner found on the phone are repaired, the search is a
compact panel over the page, the music and the video folders of the phone
are two separate switches, and the shuffle is **a setting**:

*Settings → Listening and transitions → Shuffle order* offers **Planned**
(the order is worked out — the artists are kept apart, the run rises and
falls, the songs that have not been heard come first) and **Random** (the
plain dice roll of the earlier releases). The choice is kept on the phone,
so it survives a restart.
