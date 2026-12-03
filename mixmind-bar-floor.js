/* MixMind bar-aligned floor (2026-11-05) — the musical ladder for joins that
 * cannot be proven clean.
 *
 * Owner decision (item 3, "all recommended", 2026-11-05): when MixMind cannot
 * PROVE a blend is clean, it must still use whole bars. It takes the longest
 * run of bars the hard caps allow — never an arbitrary number of seconds — and
 * the shortest it will ever call a blend is ONE WHOLE BAR. When not even one bar
 * fits, it says so and falls back to the short reset the user chose.
 *
 * This module is pure: plain numbers in, plain numbers out. No DOM, no audio,
 * no Date, no Math.random — so Play and Download cannot disagree and the rule
 * can be unit-tested in Node without a browser.
 *
 * Caps, in the order they bind (a shorter blend is always the safe direction):
 *   request : the user's / planner's requested overlap length
 *   window  : the existing 45 % A / 60 % B rule already used by
 *             AIEngine.suggestTransitionDuration()
 *   drift   : 0.149 x 60 / |ΔBPM| — the one constant (was 0.149 in the ladder
 *             and 0.15 in the gate; reconciled here into a single budget)
 *   grade   : how good the evidence is — A stems 8 bars, B analysis-only 4
 *             bars, C nothing beyond the user's ceiling
 *   ceiling : the user's Settings choice (1 / 2 / 4 / 8 bars)
 *
 * Monotonicity is a hard requirement and is unit-tested: more evidence, more
 * request, more window or more slack can never SHORTEN the chosen blend.
 */
(function () {
  'use strict';

  var DRIFT_BUDGET = 0.149;        /* seconds of drift per beat of distance */
  var HARD_MAX_BARS = 8;           /* the longest blend MixMind will call */
  /* Evidence grade caps. A grade may never buy MORE bars than a better grade,
     so C carries its own cap (2 bars — the shipped conservative length) rather
     than "whatever the ceiling allows". Found by the monotonicity test: with a
     C = ceiling rule an 8-bar ceiling let no evidence beat analysis-only
     evidence, which inverts the whole point of grading. */
  var GRADE_CAP = { A: 8, B: 4, C: 2 };
  var CEILING_OPTIONS = [1, 2, 4, 8];
  var EPS = 1e-9;

  /* 4 beats to the bar, so a bar is 240 / BPM seconds. */
  function barSecondsFromBpm(bpm) {
    var b = Number(bpm);
    return (isFinite(b) && b > 0) ? (240 / b) : 0;
  }

  /* The drift cap: how long a blend may run before the two tempos have slid
     apart by more than the budget. ΔBPM = 0 means no drift at all. */
  function driftCapSeconds(deltaBpm) {
    var d = Math.abs(Number(deltaBpm) || 0);
    return d > 0 ? (DRIFT_BUDGET * 60 / d) : Infinity;
  }

  function normaliseGrade(grade) {
    return (grade === 'A' || grade === 'B') ? grade : 'C';
  }

  function barsAllowedByGrade(grade, maxBars) {
    var g = normaliseGrade(grade);
    return Math.min(GRADE_CAP[g], maxBars);
  }

  function wholeBarsThatFit(seconds, barSeconds) {
    if (!(barSeconds > 0)) return 0;
    if (!isFinite(seconds)) return HARD_MAX_BARS;
    return Math.max(0, Math.floor(seconds / barSeconds + EPS));
  }

  /* choose({ requested, bpmA, bpmB, maxBars, grade, windowCap })
     -> { ok:true,  bars, seconds, barSeconds, bindingCap, caps, ... }
     -> { ok:false, why:'no-grid'|'no-whole-bar', barSeconds, caps, ... }      */
  function choose(input) {
    input = input || {};
    var requested = Number(input.requested) || 0;
    var bpmA = Number(input.bpmA) || 0;
    var bpmB = Number(input.bpmB) || 0;
    var grade = normaliseGrade(input.grade);

    var ceiling = Math.floor(Number(input.maxBars) || 0);
    if (!isFinite(ceiling) || ceiling < 0) ceiling = 0;
    if (ceiling > HARD_MAX_BARS) ceiling = HARD_MAX_BARS;

    var windowCap = input.windowCap === undefined || input.windowCap === null
      ? Infinity : Number(input.windowCap);
    if (isNaN(windowCap)) windowCap = Infinity;

    /* The outgoing song's tempo defines the bar (owner decision, item 3 D8);
       the incoming tempo is the documented fallback when A has none. */
    var barSeconds = barSecondsFromBpm(bpmA) || barSecondsFromBpm(bpmB);
    var deltaBpm = Math.abs(bpmA - bpmB);
    var driftCap = driftCapSeconds(deltaBpm);

    var out = {
      schemaVersion: 'bar-floor/1',
      requested: requested,
      barSeconds: barSeconds,
      bpmA: bpmA,
      bpmB: bpmB,
      deltaBpm: deltaBpm,
      driftCapSeconds: driftCap,
      windowCapSeconds: windowCap,
      maxBars: ceiling,
      grade: grade
    };

    if (!(barSeconds > 0) || !(requested > 0)) {
      return Object.freeze(Object.assign({}, out, { ok: false, why: 'no-grid', bindingCap: 'none', caps: null }));
    }

    var caps = {
      request: wholeBarsThatFit(requested, barSeconds),
      window: wholeBarsThatFit(windowCap, barSeconds),
      drift: wholeBarsThatFit(driftCap, barSeconds),
      grade: GRADE_CAP[grade],   /* the grade's own allowance, not the ceiling */
      ceiling: ceiling
    };

    /* The binding cap is the smallest one, with an explanatory tie-break:
       tempo, then song window, then the request, then the evidence grade. */
    var order = ['drift', 'window', 'request', 'grade', 'ceiling'];
    var binding = 'ceiling';
    var lowest = Infinity;
    for (var i = 0; i < order.length; i++) {
      var key = order[i];
      if (caps[key] < lowest) { lowest = caps[key]; binding = key; }
    }

    var bars = Math.min(caps.request, caps.window, caps.drift, caps.grade, caps.ceiling);
    var frozenCaps = Object.freeze(caps);

    if (!(bars >= 1)) {
      var why = (caps.drift < 1 && isFinite(driftCap)) ? 'no-whole-bar'
        : (caps.window < 1 ? 'window'
          : (caps.request < 1 ? 'request' : 'no-whole-bar'));
      return Object.freeze(Object.assign({}, out, {
        ok: false, why: why, bindingCap: binding, caps: frozenCaps
      }));
    }

    var seconds = bars * barSeconds;
    /* Belt and braces: the chosen length must satisfy every cap as measured in
       milliseconds, so a floating-point surprise can never exceed a limit. */
    if (Math.round(seconds * 1000) > Math.round(requested * 1000) ||
        (isFinite(windowCap) && Math.round(seconds * 1000) > Math.round(windowCap * 1000)) ||
        (isFinite(driftCap) && Math.round(seconds * 1000) > Math.round(driftCap * 1000))) {
      return Object.freeze(Object.assign({}, out, {
        ok: false, why: 'no-whole-bar', bindingCap: binding, caps: frozenCaps
      }));
    }

    return Object.freeze(Object.assign({}, out, {
      ok: true,
      bars: bars,
      seconds: seconds,
      bindingCap: binding,
      caps: frozenCaps
    }));
  }

  window.MixMindBarFloor = Object.freeze({
    DRIFT_BUDGET: DRIFT_BUDGET,
    HARD_MAX_BARS: HARD_MAX_BARS,
    CEILING_OPTIONS: CEILING_OPTIONS,
    barSecondsFromBpm: barSecondsFromBpm,
    driftCapSeconds: driftCapSeconds,
    barsAllowedByGrade: barsAllowedByGrade,
    choose: choose
  });
})();
