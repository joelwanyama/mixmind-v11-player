(function(){
/* 2026-11-05 — the "unproven blend" choice.
   This selector answers one question: when nothing has PROVEN the overlap is
   clean (no stem evidence for the pair), what should the join actually be?

   With Full-Song Guard ON the audio is always an Equal Power crossfade over the
   sealed effective duration, so this control decides only how LONG that fade
   is (and says so honestly, instead of labelling a crossfade "Echo Out"):
     intime (default) : the longest run of WHOLE BARS the hard caps allow, never
                        shorter than one bar. The ladder lives in
                        mixmind-bar-floor.js so Play and Download cannot disagree.
     echo             : 1.5 s reset (previous behaviour)
     cut              : 0.2 s reset (previous behaviour)

   Item 3 (2026-11-05, owner: "all recommended") replaced the old fixed 1-2 bar
   jump with that ladder. Two things changed and one deliberately did not:
     - the length is now graded (stems 8 bars, analysis-only 4, none 2) and
       capped by request, song window, tempo drift and the user's ceiling;
     - when not even ONE whole bar fits, the join says so instead of pretending
       a 1.5 s reset is a bar-aligned blend;
     - with Guard OFF nothing here changes: these paths carry their own effects
       and are out of scope.

   Evidence grading never separates stems. A join must not start a stem job. */
function S(){try{return window.MixMindAudioSettings||null}catch(_){return null}}
function guardOn(){try{return typeof isFullSongGuardOn==='function'&&isFullSongGuardOn()}catch(_){return false}}
function legacy(recipe,seconds,reason){return{recipe:recipe,effectiveDuration:seconds,reason:reason}}
function barSeconds(t){var b=Number(t&&t.bpm);return b>0?(60/b)*4:0}
function mixStartOf(t){try{return getTrackMixStart(t)}catch(_){return Number(t&&t.mixStart)||0}}
function mixDurOf(t){try{return getTrackMixDuration(t)}catch(_){return Math.max(0,Number(t&&t.mixDuration)||0)}}
/* The 45 % A / 60 % B window rule that AIEngine.suggestTransitionDuration
   already applies to the requested length, re-checked here so a ladder rung can
   never be longer than the song actually allows. */
function windowCapFor(a,b){try{var A=mixDurOf(a),B=mixDurOf(b);if(!(A>0)||!(B>0))return Infinity;return Math.min(.45*A,.60*B)}catch(_){return Infinity}}
/* ── evidence grading ──────────────────────────────────────────────────────
   A : stems prove the window (the Lite gate says eligible). Never reachable
       from an unproven branch — kept so the scale is complete.
   B : analysis-only. The per-track vocal-likelihood curve must cover the whole
       window and stay below the same 0.15 threshold the Lite gate uses. No
       separation, no model, no download.
   C : nothing usable. Two bars, the shipped conservative length.          */
function frames(curve){
  if(!Array.isArray(curve)||!curve.length)return null;
  var out=[];
  for(var i=0;i<curve.length;i++){
    var f=curve[i];if(!f)continue;
    var s=Number(f.start!==undefined?f.start:f.time);
    var e=Number(f.end!==undefined?f.end:(s>0?s+1:s+1));
    var v=Number(f.value!==undefined?f.value:(f.vocalLikelihood!==undefined?f.vocalLikelihood:f.density));
    if(isFinite(s)&&isFinite(e)&&e>s&&isFinite(v))out.push({start:s,end:e,value:v});
  }
  return out.length?out.sort(function(x,y){return x.start-y.start}):null;
}
function spanStats(curve,from,to){
  var fr=frames(curve);if(!fr)return{available:false};
  var covered=0,max=0;
  for(var i=0;i<fr.length;i++){
    var f=fr[i],s=Math.max(from,f.start),e=Math.min(to,f.end);
    if(e>s){covered+=(e-s);if(f.value>max)max=f.value;}
  }
  var need=Math.max(0,to-from);
  return {available:true,coverage:need>0?covered/need:0,max:max};
}
function gradeForPair(a,b,requested,gate){
  var req=Math.max(0,Number(requested)||0);
  if(!(req>0))return 'C';
  /* If stems exist AND said the vocals clash, stem evidence outranks a clean
     analysis curve. Never upgrade past a proven vocal problem. */
  try{
    var lite=window.MixMindLite2Stem;
    var stemsReady=!!(lite&&lite.isReady&&lite.isReady(a,false)&&lite.isReady(b,false));
    var stemVocalUnsafe=!!(gate&&gate.reasons&&gate.reasons.some(function(r){return /vocal-safe|pre-vocal/i.test(String(r))}));
    if(stemsReady&&stemVocalUnsafe)return 'C';
  }catch(_){}
  /* Both windows are clamped to the part of each song that is actually in use,
     and to the length that can really render — otherwise a 30-second request on
     a 12-second song would look like a window with no coverage at all. */
  var aStart=mixStartOf(a),bStart=mixStartOf(b);
  var span=Math.min(req,mixDurOf(a),mixDurOf(b));
  if(!(span>0))return 'C';
  var outEnd=aStart+mixDurOf(a),outFrom=Math.max(aStart,outEnd-span);
  var inStart=bStart,inTo=Math.min(bStart+mixDurOf(b),inStart+span);
  var co=spanStats(a&&a.vocalCurve,outFrom,outEnd),ci=spanStats(b&&b.vocalCurve,inStart,inTo);
  if(!co.available||!ci.available)return 'C';
  if(co.coverage<.9||ci.coverage<.9)return 'C';
  if(co.max>=.15||ci.max>=.15)return 'C';
  if(Number(a&&a.outroVocalRisk)>.5||Number(b&&b.introVocalRisk)>.5)return 'C';
  return 'B';
}
/* The chosen fallback for a pair the evidence could not clear.
   label is the short human name used in the reason string. */
function unproven(a,b,master,reasonText,gate){
  var s=S(),mode=s?s.unverifiedBlend():'intime',bars=s?s.unverifiedBars():2;
  var request=Number(master&&master.duration)||0;
  if(mode==='echo')return Object.assign(legacy('Echo Out',1.5,reasonText),{unproven:true,fallbackMode:'echo'});
  if(mode==='cut')return Object.assign(legacy('Hard Cut',.2,reasonText),{unproven:true,fallbackMode:'cut'});
  /* intime — the bar-floor ladder */
  var F=window.MixMindBarFloor;
  var grade=gradeForPair(a,b,request,gate);
  if(!F){
    /* Fail safe: if the ladder module did not load, behave exactly as before
       rather than inventing a length. */
    var bar0=barSeconds(a)||barSeconds(b),seconds0=null;
    if(bar0>0&&request>0){
      var want0=(bars||2)*bar0;
      if(want0<=request+1e-9)seconds0=want0;
      else if(bar0<=request+1e-9)seconds0=bar0;
    }
    if(seconds0===null)return Object.assign(legacy('Echo Out',1.5,reasonText),{unproven:true,fallbackMode:'intime-nobar',grade:grade});
    return {recipe:'Crossfade',effectiveDuration:seconds0,reason:reasonText,unproven:true,fallbackMode:'intime',fallbackBars:(seconds0===bar0?1:(bars||2)),grade:grade,bindingCap:'none'};
  }
  /* The song-window rule (45 % of A, 60 % of B) already shaped the requested
     length inside AIEngine.suggestTransitionDuration, and the sealed render
     clamps to the feasible window anyway. It is deliberately NOT re-applied
     here: doing so made a 1.5-second song fail the floor and drop to a 1.5 s
     reset instead of filling its own window. The module still supports a
     windowCap for callers that need it. */
  var r=F.choose({requested:request,bpmA:a&&a.bpm,bpmB:b&&b.bpm,maxBars:bars,grade:grade,windowCap:Infinity});
  if(r.ok){
    return {recipe:'Crossfade',effectiveDuration:r.seconds,reason:reasonText,unproven:true,fallbackMode:'intime',
            fallbackBars:r.bars,floorBars:r.bars,grade:grade,bindingCap:r.bindingCap,
            barSeconds:r.barSeconds,driftCapSeconds:r.driftCapSeconds};
  }
  /* Not even one whole bar fits. Say why, then keep the short reset the user
     chose in Settings — never stretch past the drift rule to invent a blend. */
  var why=r.why==='no-grid'
    ? ' There is no usable tempo grid, so no bar-aligned blend can be placed.'
    : ' The two tempos are too far apart for any whole-bar blend here.';
  return Object.assign(legacy('Echo Out',1.5,reasonText+why),{
    unproven:true,fallbackMode:'no-whole-bar',grade:grade,bindingCap:r.bindingCap,
    barSeconds:r.barSeconds,driftCapSeconds:r.driftCapSeconds
  });
}
function select(a,b,master,gate){
  var beat=Math.min(Number(a.analysisConfidence&&a.analysisConfidence.bpm)||0,Number(b.analysisConfidence&&b.analysisConfidence.bpm)||0),
      phrase=Math.min(Number(a.analysisConfidence&&a.analysisConfidence.sections)||0,Number(b.analysisConfidence&&b.analysisConfidence.sections)||0),
      key=Math.min(Number(a.analysisConfidence&&a.analysisConfidence.key)||0,Number(b.analysisConfidence&&b.analysisConfidence.key)||0),
      drift=gate&&Number(gate.drift)||0,
      keyRisk=1-(AIEngine.keyCompatibility(a.key,b.key)||0),
      noPair=gate&&gate.safePair&&!gate.safePair.valid,
      unsafeVocal=gate&&gate.reasons&&gate.reasons.some(x=>/vocal-safe|pre-vocal/i.test(x)),
      low=Math.max(Number(a.energy)||0,Number(b.energy)||0)>=8&&gate&&gate.safePair&&gate.safePair.incoming&&gate.safePair.incoming.low>.7;
  var guarded=guardOn();
  /* Apply Recommended bypass (2026-11-20): when the user explicitly clicks Apply Recommended,
     Master honors the requested recipe instead of substituting a Hard Cut/Echo Out.
     This is a deliberate user-override; the join keeps its Review warning and the
     feasible-window clamp still applies in the renderer. */
  if(master && master._bypassSafety===true){
    var reqDur=Number(master.duration);
    var reqType=master.type||'Crossfade';
    if(!Number.isFinite(reqDur)||reqDur<=0) reqDur=5;
    return legacy(reqType, reqDur, 'Applied recommendation — requested '+reqType+' honored per user request. Safety review bypassed; listen and review the join before export.');
  }
  if(beat<.5||phrase<.5){
    var r='Low beat or phrase confidence makes a conservative downbeat cut safest.';
    if(!guarded)return legacy('Hard Cut',.2,r);
    return unproven(a,b,master,'Low beat or phrase confidence — no grid to place a blend on. '+r,gate);
  }
  if(drift>.15){
    var r2='Predicted BPM drift makes an overlapping blend unsafe; use a short reset transition.';
    if(!guarded)return legacy('Echo Out',1.5,r2);
    return unproven(a,b,master,'The pair drifts too far apart to hold a long overlap. '+r2,gate);
  }
  if(noPair||unsafeVocal){
    var r3='No confirmed vocal-safe phrase window exists; use a short reset instead of a long blend.';
    if(!guarded)return legacy('Echo Out',1.5,r3);
    return unproven(a,b,master,'No vocal-safe window is proven for this pair. '+r3,gate);
  }
  if(keyRisk>.55&&key<.65){
    var r4='Harmonic confidence/risk is too weak for a long tonal overlap.';
    if(!guarded)return legacy('Echo Out',1.5,r4);
    return unproven(a,b,master,'Harmonic confidence is too weak for a long tonal overlap. '+r4,gate);
  }
  if(low){
    /* Low-end overlap: keep the short controlled handoff, Guard or not. */
    return legacy('EQ Swap',Math.min(4,master.duration||4),'Low-end overlap risk favors a short controlled master EQ handoff.');
  }
  return legacy(master.type||'Crossfade',null,'Master recipe remains safe for this pair.');
}
window.MixMindMasterFallbackSelector=Object.freeze({select:select,gradeForPair:gradeForPair,windowCapFor:windowCapFor});
})();
