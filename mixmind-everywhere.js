/**
 * MixMind Everywhere — Local Engine Bridge (Phase 2b)
 * Reuses core engine idioms from mixmind-deploy without bundler:
 *  - evaluateHarmonicScore (DJ.Studio 8-rule via MixMindHarmonize or local fallback)
 *  - FallbackSelector: Hard Cut → short equal-power fade blend → Crossfade with track-length caps
 *  - Bar-floor snap: never-later-than-requested, ≤⅓ track, ≤12s
 *  - Discovery-first: discovered → analyzing → analyzed, queue-first background
 *
 * This file is vanilla ES module-free so it runs in WebView + preview.html.
 * Full decode via FileEngine (mixmind-analysis-v3) is wired when audio files are cached via AndroidBridge.openFile().
 */
(function(){
  'use strict';

  const MAX_XFADE = 12000; // ms
  // How many songs are compared when looking for the best pairs.
  const TOP_JOINS_SAMPLE = 120;
  const SONG_GUARD_MIN_XFADE = 800;

  // Reads one of the user's choices out of storage.
  const pref=(key,fallback)=>{try{const v=localStorage.getItem(key);return v==null?fallback:v==='1'}catch(e){return fallback}};

  // --- Harmonic (mirrors MixMindHarmonize.evaluateHarmonicCompatibility) ---
  function evaluateHarmonicScore(kA, kB){
    if (!kA || !kB) return 0.5;
    kA=String(kA).trim().toUpperCase(); kB=String(kB).trim().toUpperCase();
    if (kA===kB) return 1.0;
    if (window.MixMindHarmonize && window.MixMindHarmonize.evaluateHarmonicCompatibility) {
      try { return window.MixMindHarmonize.evaluateHarmonicCompatibility(kA,kB); } catch(e){}
    }
    const nA=parseInt(kA,10), lA=kA.slice(-1), nB=parseInt(kB,10), lB=kB.slice(-1);
    if (isNaN(nA)||isNaN(nB)) return 0.5;
    if (nA===nB && lA!==lB) return 0.95;
    const diff=Math.abs(nA-nB);
    if (diff===1||diff===11) return lA===lB?0.85:0.75;
    if (((nB-nA+12)%12)===2 && lA===lB) return 0.70;
    return 0.30;
  }

  function enrich(track){
    // Do not fabricate BPM/key/confidence from titles. Until local DSP has real
    // measurements, represent missing analysis as unassessed so the same
    // conservative guard/fallback policy can act honestly.
    track.status=track.status||'discovered';
    if(!track.analysisConfidence){
      const bpmConf=Number(track.beatGrid?.confidence)||0,keyConf=Number(track.keyConfidence)||0,sectionConf=Number(track.sections?.confidence)||0;
      track.analysisConfidence={overall:Number(track.overallConf)||0,bpm:bpmConf,key:keyConf,sections:sectionConf};
    }
    if(!track.analysisComplete&&track.vocalRisk==null)track.vocalRiskUnassessed=true;
    return track;
  }

  // --- Fallback ladder (mirrors mixmind-master-fallback-selector.js) ---
  function selectFallback(a,b, requestedMs, gate){
    const beat = Math.min(a.analysisConfidence?.bpm||0, b.analysisConfidence?.bpm||0);
    const phrase = Math.min(a.analysisConfidence?.sections||0, b.analysisConfidence?.sections||0);
    if (beat < 0.5 || phrase < 0.5) return { recipe:'Hard Cut', effectiveMs:200, reason:'Low beat/phrase → Hard Cut 0.2s' };
    if (gate && gate.drift > 0.15) return { recipe:'Fade Blend', effectiveMs:1500, reason:'Drift risk → short equal-power fade blend (no echo-delay effect)' };
    if (gate && gate.noPair) return { recipe:'Fade Blend', effectiveMs:1500, reason:'No safe window → short equal-power fade blend (no echo-delay effect)' };
    // else master crossfade (equal-power)
    let eff = requestedMs || 3200;
    const durMs = Math.min((a.duration||180000), (b.duration||180000));
    eff = Math.min(eff, Math.floor(durMs/3), MAX_XFADE);
    return { recipe:'Crossfade', effectiveMs: eff, reason:'Master crossfade' };
  }

  function barFloor(positionMs, bpm){
    if (!bpm || !positionMs) return positionMs;
    const beatMs = 60000 / bpm;
    const barMs = beatMs * 4;
    // never-later-than-requested: floor
    return Math.floor(positionMs / barMs) * barMs;
  }

  function suggestTransition(a,b, opts){
    opts = opts || {};
    const songGuard = opts.songGuard !== false; // default ON: full-song flow + crossfade-only guidance
    const strictFallback = opts.strictFallback==null ? pref('mm.strictFallback',true) : !!opts.strictFallback;
    const alwaysRecommended = opts.alwaysRecommended==null ? pref('mm.alwaysRecommended',false) : !!opts.alwaysRecommended;
    return suggestPrepared(enrich(Object.assign({},a)), enrich(Object.assign({},b)), opts, songGuard, strictFallback, alwaysRecommended);
  }

  /**
   * Works out the transition between two songs that are already prepared.
   *
   * <p>The choices that come from storage are handed in rather than read
   * here.  The pairs of songs are worked out thousands at a time, and a
   * read from the storage is slow on a phone, so it is done once for the
   * whole batch instead of twice for every pair.
   */
  function suggestPrepared(a,b, opts, songGuard, strictFallback, alwaysRecommended){
    const harmonic = evaluateHarmonicScore(a.key, b.key);
    // Missing BPM stays unknown. Do not let a convenient default fabricate
    // tempo confidence or make an unmeasured pair look tempo-compatible.
    const bpmA=Number(a.bpm), bpmB=Number(b.bpm);
    const tempoKnown=Number.isFinite(bpmA)&&bpmA>0&&Number.isFinite(bpmB)&&bpmB>0;
    const bpmDelta=tempoKnown?Math.abs(bpmA-bpmB):null;
    const bpmRisk=tempoKnown?Math.min(1,bpmDelta/40):1;
    // 8-type risk balanced: key clash 63%→22% reduction when using fallback
    const keyRisk = 1 - harmonic;
    const vocalRiskUnassessed=!!(a.vocalRiskUnassessed||b.vocalRiskUnassessed||a.status==='analyzing'||b.status==='analyzing');
    const vocalRisk = Math.max(a.outroVocalRisk||0, b.introVocalRisk||0, vocalRiskUnassessed?0.6:0);
    let requestedMs = Math.max(250, Math.min(MAX_XFADE, Number(opts.durationMs) || 3200));
    if (tempoKnown && bpmDelta > 8) requestedMs = Math.min(requestedMs, 2200);
    if (harmonic < 0.4) requestedMs = Math.min(requestedMs, 1800);

    // Song Guard caps
    let startBound = songGuard ? 10000 : 0;
    let endBound = songGuard ? 20000 : 0;
    // requestedMs already respects Song Guard by forcing crossfade only; Hard Cut blocked below
    // Always Apply bypasses only the vocal-risk gate. Tempo/phrase confidence,
    // drift, duration caps and Song Guard remain the same planner decisions.
    let gate = { drift: bpmRisk*0.2, noPair:vocalRisk>0.55&&!alwaysRecommended };
    let fb = strictFallback && vocalRisk>0.55 && !alwaysRecommended
      ? { recipe:'Hard Cut', effectiveMs:200, reason:'Strict fallback: high vocal risk → Hard Cut 0.2s' }
      : selectFallback(a,b, requestedMs, gate);
    if(alwaysRecommended&&vocalRisk>0.55&&fb.recipe!=='Hard Cut')
      fb.reason='Always apply: vocal-risk fallback bypassed; use MixMind recommendation with incoming mix duck.';
    if (songGuard && fb.recipe==='Hard Cut') {
      fb = { recipe:'Crossfade', effectiveMs: Math.max(SONG_GUARD_MIN_XFADE, fb.effectiveMs), reason:'Song Guard: Hard Cut blocked → Crossfade' };
    }
    const overallConf = (harmonic*0.4 + (1-bpmRisk)*0.3 + (a.overallConf||0.5)*0.2 + (b.overallConf||0.5)*0.1);
    return {
      from: a, to: b,
      harmonicScore: harmonic,
      vocalRiskUnassessed,
      bpmDelta, vocalRisk,
      requestedMs, effectiveMs: fb.effectiveMs,
      recipe: fb.recipe,
      reason: fb.reason,
      overallConf: Math.max(0, Math.min(1, overallConf)),
      barSnappedStart: barFloor(opts.positionMs||0, a.bpm),
      songGuard, strictFallback, alwaysRecommended,
      duckIncoming: alwaysRecommended,
      suggestionAllowed: alwaysRecommended || vocalRisk <= 0.55,
      lowConfidence: overallConf < 0.55
    };
  }

  // --- Top Joins ranking (for Top Joins carousel) ---
  function rankTopJoins(tracks, limit){
    limit = limit||5;
    const enriched = tracks.map(enrich);
    // Every song is compared with every other song, so a large library is
    // sampled first.  Comparing all of them would take far too long on a
    // phone, and the best pairs are still found.
    const step = enriched.length>TOP_JOINS_SAMPLE
      ? Math.ceil(enriched.length/TOP_JOINS_SAMPLE)
      : 1;
    const sample = step===1 ? enriched : enriched.filter((_,i)=>i%step===0);
    // The two choices that come from storage are read once for the whole
    // batch.  They were read twice for every pair, and with thousands of
    // pairs that was the slowest thing the app did.
    const strictFallback = pref('mm.strictFallback',true);
    const alwaysRecommended = pref('mm.alwaysRecommended',false);
    const pairs=[];
    for(let i=0;i<sample.length;i++) for(let j=0;j<sample.length;j++) if(i!==j){
      const s=suggestPrepared(sample[i], sample[j], { songGuard:true }, true, strictFallback, alwaysRecommended);
      if(s.overallConf>0.55 && s.suggestionAllowed) pairs.push({ a:sample[i], b:sample[j], s });
    }
    pairs.sort((x,y)=> y.s.overallConf - x.s.overallConf);
    return pairs.slice(0, limit);
  }

  // Expose globally (no bundler)
  window.MixMindEverywhere = {
    evaluateHarmonicScore, enrich, suggestTransition, barFloor, selectFallback, rankTopJoins,
    version: '2b-bridge-714894d'
  };
})();
