/**
 * mixmind-tempo-confidence.js
 *
 * THE ONE tempoConfidence.
 *
 * WHY THIS MODULE EXISTS
 * ----------------------
 * Until 2026-11-06 this function lived in three places: as a FileEngine method,
 * inside the deep-analysis worker's source string, and inside the
 * standard-analysis worker's source string. The first two agreed; the third had
 * drifted into different maths — it never read `topCounts`, so it ignored the
 * runner-up tempo completely and scored peak support against 80 instead of 40.
 *
 * Measured over a deterministic 400-case sweep the drifted copy read up to
 * 0.45 higher than the app (0.65 vs 0.20 on the same input), and on 5 of 10
 * realistic vectors the two landed on opposite sides of 0.5. That 0.5 is the
 * threshold in mixmind-lite-gatekeeper.js:
 *
 *     if (phrase < .5 || beat < .5) reasons.push('Phrase or beat confidence is too low.')
 *
 * `beat` comes from analysisConfidence.bpm <- beatGrid.confidence <- this
 * function. So the same track could be offered a Lite transition when analysed
 * on the balanced/fast path and refused on the deep path — with the fast path
 * always the more permissive one, which is backwards from this codebase's own
 * "honesty before optimism" rule. A track with two competing tempos scored
 * exactly like a clean one.
 *
 * HOW IT IS KEPT AS ONE
 * ---------------------
 * The two analysis workers are built from template literals, so they cannot
 * call a function — they need source text. Rather than paste a copy (which is
 * how the drift started), `SRC` is derived from the function itself with
 * toString(). There is physically one implementation; the workers receive it.
 * You cannot edit one and forget the other, and test-tempo-confidence-parity.js
 * fails the build if a second copy ever reappears anywhere in the source.
 *
 * The formula is unchanged from the app's long-standing version — this module
 * removes the duplicate, it does not re-tune the number.
 */
(function () {
  'use strict';

  /**
   * How much to trust a detected BPM, 0.2 .. 0.95.
   *
   * @param {number} maxCount        votes for the winning tempo bin
   * @param {number} totalIntervals  total intervals considered
   * @param {number} peakCount       onset peaks found
   * @param {Array}  topCounts       tempo bins, descending; [1] is the runner-up
   * @param {boolean} normalized     true if a half/double correction was applied
   * @returns {number} confidence in [0.2, 0.95]
   */
  function tempoConfidence(maxCount, totalIntervals, peakCount, topCounts, normalized) {
    if (!totalIntervals || !maxCount) return 0.2;
    const agreement = maxCount / totalIntervals;
    const peakSupport = Math.min(1, peakCount / 40);
    const second = topCounts[1] ? topCounts[1].count || 0 : 0;
    const ambiguity = second > 0 ? second / maxCount : 0;
    let confidence = 0.25 + agreement * 0.45 + peakSupport * 0.20 - ambiguity * 0.18;
    if (normalized) confidence -= 0.06; // half/double correction is useful but adds uncertainty
    return Math.max(0.2, Math.min(0.95, confidence));
  }

  /**
   * Source text for the analysis workers.
   *
   * Derived, never pasted. `var tempoConfidence = <the real function>` so the
   * worker gets a callable with the expected name no matter how this file is
   * bundled or renamed.
   */
  var SRC = 'var tempoConfidence = ' + tempoConfidence.toString() + ';';

  window.MixMindTempoConfidence = Object.freeze({
    compute: tempoConfidence,
    SRC: SRC,
    /** exposed for the parity test: the exact text the workers will run */
    sourceForWorkers: function () { return SRC; }
  });
})();
