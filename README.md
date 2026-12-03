# MixMind V11 — local player (web assets)

These are the exact ten web assets packaged inside the V11 Android player
(`android/app/src/main/assets` in the MixMind repository, branch `apk`).
They are published here so the player can be opened in a browser:

    https://joelwanyama.github.io/mixmind-v11-player/

The files are byte-identical to the APK payload - the same SHA-256 hashes are
verified before every publish.

| file | role |
| --- | --- |
| `index.html` | the player: library, folders, queue, player sheet, controls |
| `globals.css` | the theme tokens and base styles |
| `canonical-ai-engine.js` | canonical transition engine (risk, duration, sequencing) |
| `canonical-join-planner.js` | sealed two-track join planning |
| `file-engine.js` | local DSP analysis (beat grid, key, sections, texture) |
| `mixmind-bar-floor.js` | bar-aligned floor for unproven blends |
| `mixmind-everywhere.js` | offline engine bridge (harmonic score, fallback ladder) |
| `mixmind-master-fallback-selector.js` | the "unproven blend" choice |
| `mixmind-tempo-confidence.js` | the single tempo-confidence implementation |
| `decode-queue.js` | discovery-first decode/analysis queue |

The Android app is the product: it loads these files from the APK and talks to
them over the native bridge. In a browser the player opens, scans a library,
and plays, but it has no access to the device media store.
