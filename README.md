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
`MixMind-V16-release.apk`.

## V16

The ten faults the owner found on the phone are repaired, the search is a
compact panel over the page, the music and the video folders of the phone
are two separate switches, and the shuffle is **a setting**:

*Settings → Listening and transitions → Shuffle order* offers **Planned**
(the order is worked out — the artists are kept apart, the run rises and
falls, the songs that have not been heard come first) and **Random** (the
plain dice roll of the earlier releases). The choice is kept on the phone,
so it survives a restart.
