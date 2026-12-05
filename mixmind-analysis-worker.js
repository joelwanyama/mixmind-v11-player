/**
 * MixMind Local — Analysis Worker
 *
 * The measuring of a song is the one piece of work that can take a whole
 * second, and it used to happen on the screen's own thread.  That is why
 * the player was not smooth while songs were being measured, and why the
 * person could stop the measuring and still find the app slow.
 *
 * The sound of the song is brought here, and the measuring happens here.
 * The screen is left alone.
 *
 * The worker is made once and used for every song.  It is never made
 * again, so opening the app does not make a hundred little workers.
 *
 * The numbers that come back are the same numbers the engine has always
 * produced: the same engine is used, on the same sound, in the same order.
 * Only the place it runs has changed.
 *
 * Messages in:
 *   {type:'analyze', job:<n>, samples:Float32Array, sampleRate:<n>,
 *    length:<n>, duration:<n>}
 *   {type:'unbase64', job:<n>, text:<base64>}
 *
 * Messages out:
 *   {type:'ready'}
 *   {type:'done', job:<n>, result:{...}}
 *   {type:'failed', job:<n>, error:<text>}
 *   {type:'unbase64ed', job:<n>, bytes:<ArrayBuffer>}
 */
'use strict';

(function () {

  var engine = null;
  var ready = false;

  /**
   * Brings the measuring engine into the worker.
   *
   * <p>The engine is a plain script that expects a window, so the worker
   * gives it one.  There are three ways to get it in, and they are tried
   * in turn: the ordinary way, the way that reads the file itself, and
   * the way that asks the phone.  If all three fail the worker says so,
   * and the page does the work itself instead.
   */
  function loadEngine() {
    if (self.FileEngine) {
      engine = self.FileEngine;
      ready = true;
      return true;
    }
    self.window = self;
    try {
      importScripts('mixmind-tempo-confidence.js', 'file-engine.js');
    } catch (e) {
      /* the next way is tried */
    }
    if (!self.FileEngine) {
      try {
        runScript('mixmind-tempo-confidence.js');
        runScript('file-engine.js');
      } catch (e) {
        /* the last way is tried */
      }
    }
    if (!self.FileEngine) {
      try {
        runScript('mixmind-tempo-confidence.js');
        runScript('file-engine.js');
      } catch (e) {
        /* the engine is not here */
      }
    }
    engine = self.FileEngine || null;
    ready = !!engine;
    return ready;
  }

  /**
   * Runs a script of the app's own, read from the phone.
   *
   * <p>The script is run inside a function, so that the names it declares
   * with {@code const} stay inside it, the way they do when the script is
   * loaded the ordinary way.
   */
  function runScript(url) {
    var text = null;
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, false);
      xhr.send(null);
      text = xhr.responseText;
    } catch (e) {
      text = null;
    }
    if (!text) {
      throw new Error('could not read ' + url);
    }
    /* eslint-disable no-new-func */
    (new Function(text)).call(self);
    /* eslint-enable no-new-func */
  }

  /**
   * The sound of the song, in the shape the engine expects.
   *
   * <p>The engine only ever asks for the number of channels, the length,
   * the rate and the samples of a channel, so this is enough.
   */
  function makeBuffer(samples, sampleRate, length, duration) {
    return {
      numberOfChannels: 1,
      length: length,
      sampleRate: sampleRate,
      duration: duration,
      getChannelData: function () {
        return samples;
      }
    };
  }

  /**
   * Measures a song.
   */
  function analyze(job, samples, sampleRate, length, duration) {
    var buffer = makeBuffer(samples, sampleRate, length, duration);
    var beatGrid = engine.detectBeatGrid(buffer);
    var key = engine.detectKeyDetailed ? engine.detectKeyDetailed(buffer) : null;
    var energyCurve = engine.detectEnergyCurve ? engine.detectEnergyCurve(buffer, 2) : null;
    var energy = (energyCurve && engine.energyScoreFromCurve)
      ? engine.energyScoreFromCurve(energyCurve) : null;
    var sections = engine.detectSections
      ? engine.detectSections(buffer, beatGrid && beatGrid.bpm, beatGrid, energyCurve) : null;
    var texture = engine.detectVocalDensityCurve
      ? engine.detectVocalDensityCurve(buffer, 2) : null;
    var summary = (texture && texture.summary) || {};
    var bpmConfidence = Number(beatGrid && beatGrid.confidence) || 0.2;
    var keyConfidence = Number(key && key.confidence) || 0.2;
    var sectionConfidence = Number(sections && sections.confidence) || 0.2;
    return {
      bpm: (beatGrid && beatGrid.bpm) || null,
      key: (key && key.key) || null,
      energy: energy || null,
      overallConf: (bpmConfidence + keyConfidence + sectionConfidence) / 3,
      analysisConfidence: {
        overall: (bpmConfidence + keyConfidence + sectionConfidence) / 3,
        bpm: bpmConfidence,
        key: keyConfidence,
        sections: sectionConfidence
      },
      beatGrid: beatGrid || null,
      sections: sections || null,
      vocalRisk: summary.vocalRisk,
      introVocalRisk: summary.introVocalRisk,
      outroVocalRisk: summary.outroVocalRisk,
      vocalCurve: (texture && texture.curve) || null
    };
  }

  /**
   * Turns a song's text of base64 back into the bytes of the song.
   *
   * <p>Doing this here rather than on the screen's own thread is the
   * difference between a measurement that nobody notices and one that
   * stops the app for a moment: the text of a whole song is millions of
   * characters, and turning them into bytes one at a time takes long
   * enough to be felt.
   */
  function unbase64(text) {
    var bin = atob(text);
    var n = bin.length;
    var out = new Uint8Array(n);
    for (var i = 0; i < n; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out.buffer;
  }

  self.onmessage = function (event) {
    var data = event && event.data;
    if (!data || typeof data !== 'object') return;
    if (data.type === 'unbase64') {
      try {
        var bytes = unbase64(String(data.text || ''));
        self.postMessage({ type: 'unbase64ed', job: data.job, bytes: bytes }, [bytes]);
      } catch (e) {
        self.postMessage({
          type: 'failed',
          job: data.job,
          error: String((e && e.message) || e)
        });
      }
      return;
    }
    if (data.type === 'init') {
      var ok = loadEngine();
      self.postMessage({ type: ok ? 'ready' : 'failed', error: ok ? '' : 'the measuring engine could not be loaded' });
      return;
    }
    if (data.type !== 'analyze') return;
    if (!ready) {
      if (!loadEngine()) {
        self.postMessage({ type: 'failed', job: data.job, error: 'the measuring engine could not be loaded' });
        return;
      }
    }
    try {
      var result = analyze(data.job, data.samples, data.sampleRate, data.length, data.duration);
      self.postMessage({ type: 'done', job: data.job, result: result });
    } catch (e) {
      self.postMessage({
        type: 'failed',
        job: data.job,
        error: String((e && e.message) || e)
      });
    }
  };

})();
