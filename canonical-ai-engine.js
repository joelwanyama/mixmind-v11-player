/* Canonical AIEngine port copied from Live MixMind index.src.html (AIEngine declaration).
 * Local globals below adapt its track accessors to the offline library schema. */
(function(){'use strict';
function clamp01(v){v=Number(v);return Number.isFinite(v)?Math.max(0,Math.min(1,v)):0}
function getTrackAudioDuration(t){return Number(t&&t.durationSec)||Number(t&&t.duration)/1000||Number(t&&t.duration)||Number(t&&t.buffer&&t.buffer.duration)||180}
function getTrackMixStart(t){return Math.max(0,Number(t&&t.mixStart)||0)}
function getTrackMixDuration(t){return Math.max(0,Number(t&&t.mixDuration)||getTrackAudioDuration(t)-getTrackMixStart(t))}
function getTrackPhraseInterval(t){return Number(t&&t.phraseInterval)||((60/(Number(t&&t.bpm)||120))*16)}
function getTrackFirstBeat(t){return Number(t&&t.beatGrid&&t.beatGrid.firstBeat)||0}
function isFullSongGuardOn(){try{return localStorage.getItem('mm.songGuard')!=='0'}catch(_){return true}}
function clampTrackMixTiming(t){const d=getTrackAudioDuration(t);t.mixStart=Math.max(0,Math.min(d,Number(t.mixStart)||0));t.mixDuration=Math.max(0,Math.min(d-t.mixStart,Number(t.mixDuration)||d-t.mixStart))}
const AIEngine = {
  ALL_TRANSITIONS: [
    'Crossfade', 'Long Crossfade', 'Slow Fade', 'EQ Swap', 'Bass Swap',
    'Echo Out', 'Reverse Echo', 'Vocal Echo', 'Filter Sweep', 'Loop Out',
    'Hard Cut', 'Power Cut', 'Stutter Cut', 'Drop Swap'
  ],

  keyCompatibility(key1, key2) {
    if (!key1 || !key2) return 0;
    if (key1 === key2) return 1.0;
    const num1 = parseInt(key1);
    const num2 = parseInt(key2);
    const letter1 = key1.slice(-1);
    const letter2 = key2.slice(-1);
    if (letter1 === letter2) {
      const diff = Math.abs(num1 - num2);
      if (diff === 1 || diff === 11) return 0.95;
    }
    if (num1 === num2 && letter1 !== letter2) return 0.90;
    return 0.05;
  },

  bpmCompatibility(bpm1, bpm2) {
    if (!bpm1 || !bpm2) return 0;
    const diff = Math.abs(bpm1 - bpm2) / Math.max(bpm1, bpm2);
    if (diff <= 0.05) return 1.0;
    if (diff <= 0.07) return 0.85;
    if (diff <= 0.10) return 0.5;
    if (diff <= 0.15) return 0.2;
    return 0.05;
  },

  energyCompatibility(e1, e2) {
    const diff = Math.abs(e1 - e2);
    if (diff <= 0.5) return 1.0;
    if (diff <= 1) return 0.95;
    if (diff <= 1.5) return 0.85;
    if (diff <= 2) return 0.7;
    if (diff <= 3) return 0.5;
    if (diff <= 4) return 0.3;
    return 0.1;
  },

  compatibility(t1, t2) {
    if (!t1.analyzed || !t2.analyzed) return 0;
    const k = this.keyCompatibility(t1.key, t2.key);
    const b = this.bpmCompatibility(t1.bpm, t2.bpm);
    const e = this.energyCompatibility(t1.energy, t2.energy);
    return (k * 0.40 + b * 0.35 + e * 0.25);
  },

  getAnalysisConfidence(track, field, fallback = 0.65) {
    const value = track?.analysisConfidence?.[field];
    return Number.isFinite(value) ? clamp01(value) : fallback;
  },

  analyzeTransitionRisk(t1, t2) {
    const bpm1 = Number(t1?.bpm) || 120;
    const bpm2 = Number(t2?.bpm) || 120;
    const e1 = Number(t1?.energy) || 5;
    const e2 = Number(t2?.energy) || 5;
    const bpmDiffRatio = Math.abs(bpm1 - bpm2) / Math.max(bpm1, bpm2, 1);
    const bpmCompat = this.bpmCompatibility(bpm1, bpm2);
    const keyCompat = this.keyCompatibility(t1?.key, t2?.key);
    const energyDiff = e2 - e1;
    const absEnergyDiff = Math.abs(energyDiff);

    const bpmConf = Math.min(this.getAnalysisConfidence(t1, 'bpm'), this.getAnalysisConfidence(t2, 'bpm'));
    const keyConf = Math.min(this.getAnalysisConfidence(t1, 'key', 0.58), this.getAnalysisConfidence(t2, 'key', 0.58));
    const sectionConf = Math.min(this.getAnalysisConfidence(t1, 'sections'), this.getAnalysisConfidence(t2, 'sections'));
    const overallConf = Math.min(this.getAnalysisConfidence(t1, 'overall'), this.getAnalysisConfidence(t2, 'overall'));

    const tempoRisk = clamp01((1 - bpmCompat) * 0.85 + (1 - bpmConf) * 0.15);
    // Only strongly punish a key clash when key confidence is high enough to trust it.
    const keyRisk = keyConf >= 0.55 ? clamp01((1 - keyCompat) * 0.9) : 0.35;
    const energyRisk = clamp01(absEnergyDiff / 5);
    const phraseRisk = clamp01((1 - sectionConf) * 0.55 + (1 - bpmConf) * 0.45);
    const confidenceRisk = clamp01(1 - overallConf);
    const outgoingVocal = clamp01(Number(t1?.outroVocalRisk ?? t1?.vocalRisk ?? 0));
    const incomingVocal = clamp01(Number(t2?.introVocalRisk ?? t2?.vocalRisk ?? 0));
    const outgoingDensity = clamp01(Number(t1?.textureSummary?.outroDensity ?? t1?.densityRisk ?? 0));
    const incomingDensity = clamp01(Number(t2?.textureSummary?.introDensity ?? t2?.densityRisk ?? 0));
    const vocalConflictRisk = clamp01(Math.min(outgoingVocal, incomingVocal) * 1.15);
    const densityConflictRisk = clamp01(Math.min(outgoingDensity, incomingDensity) * 1.05);
    const textureRisk = clamp01(vocalConflictRisk * 0.62 + densityConflictRisk * 0.38);
    const overallRisk = clamp01(
      tempoRisk * 0.25 +
      keyRisk * 0.19 +
      energyRisk * 0.17 +
      phraseRisk * 0.16 +
      confidenceRisk * 0.08 +
      textureRisk * 0.15
    );

    let category = 'controlledBlend';
    let reason = 'Controlled blend for mixed compatibility';

    if (confidenceRisk > 0.55 || phraseRisk > 0.55) {
      category = 'lowConfidence';
      reason = 'Safe transition because analysis confidence is limited';
    } else if (tempoRisk > 0.68 || bpmDiffRatio > 0.12) {
      category = 'tempoMismatch';
      reason = 'Tempo mismatch protected with a reset transition';
    } else if (textureRisk > 0.42 || vocalConflictRisk > 0.55 || densityConflictRisk > 0.86) {
      category = 'denseVocalConflict';
      reason = vocalConflictRisk >= densityConflictRisk
        ? 'Vocal-heavy overlap protected with a cleaner transition'
        : 'Dense overlap protected to avoid a crowded blend';
    } else if (keyRisk > 0.80 && keyConf >= 0.60 && overallRisk > 0.30) {
      category = 'keyClash';
      reason = 'Key clash protected with a masking transition';
    } else if (energyDiff >= 2.5) {
      category = 'energyJump';
      reason = 'Energy lift shaped to feel intentional';
    } else if (energyDiff <= -2.5) {
      category = 'energyDrop';
      reason = 'Energy drop softened for a smoother cooldown';
    } else if (overallRisk < 0.28 && keyCompat >= 0.75 && bpmDiffRatio < 0.08 && absEnergyDiff <= 2.0) {
      category = 'safeBlend';
      reason = 'Smooth blend: compatible BPM, key, and energy';
    }

    return {
      tempoRisk, keyRisk, energyRisk, phraseRisk, confidenceRisk, textureRisk, vocalConflictRisk, densityConflictRisk, overallRisk,
      category, reason, bpmDiffRatio, bpmCompat, keyCompat, energyDiff,
      bpmConf, keyConf, sectionConf, overallConf, outgoingVocal, incomingVocal, outgoingDensity, incomingDensity
    };
  },

  valueAtCurve(curve, time, field, fallback = 0) {
    if (!Array.isArray(curve) || !curve.length || !Number.isFinite(time)) return fallback;
    let best = curve[0];
    for (const item of curve) {
      if (time >= (item.time || 0) && time <= (item.end || item.time || 0)) { best = item; break; }
      if (Math.abs((item.time || 0) - time) < Math.abs((best.time || 0) - time)) best = item;
    }
    const value = Number(best?.[field]);
    return Number.isFinite(value) ? clamp01(value) : fallback;
  },

  nearestGridTime(track, time, useDownbeat = true) {
    const beat = getTrackPhraseInterval(track) || Number(track?.beatInterval) || Number(track?.beatGrid?.beatInterval) || 0.5;
    const grid = useDownbeat && Number.isFinite(track?.beatGrid?.downbeatTime) && (track.beatGrid.downbeatConfidence || 0) >= 0.45
      ? track.beatGrid.downbeatTime
      : getTrackFirstBeat(track);
    const interval = useDownbeat && Number.isFinite(track?.beatGrid?.barInterval) ? track.beatGrid.barInterval : beat;
    if (!Number.isFinite(interval) || interval <= 0) return Math.max(0, time || 0);
    const n = Math.round((time - grid) / interval);
    return Math.max(0, grid + n * interval);
  },

  transitionCandidateTimes(track, role = 'out') {
    const duration = getTrackAudioDuration(track);
    const mixStart = getTrackMixStart(track);
    const mixEnd = mixStart + getTrackMixDuration(track);
    const phrase = getTrackPhraseInterval(track) || Math.max(2, (60 / (Number(track?.bpm) || 120)) * 16);
    const seeds = role === 'out'
      ? [track?.outroStart, track?.breakdownStart, mixEnd - phrase, mixEnd - phrase * 0.5, duration * 0.75]
      : [track?.introEnd ? Math.max(0, track.introEnd - phrase) : 0, 0, getTrackFirstBeat(track), track?.dropStart ? Math.max(0, track.dropStart - phrase) : 0, mixStart];
    const list = [];
    seeds.forEach(seed => {
      let t = Number(seed);
      if (!Number.isFinite(t)) return;
      t = this.nearestGridTime(track, t, true);
      const min = role === 'out' ? mixStart + Math.min(phrase, Math.max(1, getTrackMixDuration(track) * 0.2)) : 0;
      const max = role === 'out' ? Math.max(min, duration - 0.25) : Math.max(0, duration - 0.5);
      t = Math.max(min, Math.min(max, t));
      if (!list.some(x => Math.abs(x - t) < 0.25)) list.push(t);
    });
    return list.slice(0, 8);
  },

  optimizeTransitionPoints(t1, t2, risk = null) {
    risk = risk || this.analyzeTransitionRisk(t1, t2);
    const trans = this.suggestTransition(t1, t2, true);
    const overlap = this.suggestTransitionDuration(trans.type, risk, t1, t2);
    const outCandidates = this.transitionCandidateTimes(t1, 'out');
    const inCandidates = this.transitionCandidateTimes(t2, 'in');
    const phrase = Math.max(0.5, getTrackPhraseInterval(t1) || getTrackPhraseInterval(t2) || 8);
    let best = null;

    outCandidates.forEach(outEnd => {
      inCandidates.forEach(inStart => {
        const outStart = Math.max(0, outEnd - overlap);
        const inEnd = Math.min(getTrackAudioDuration(t2), inStart + overlap);
        const outDensity = this.valueAtCurve(t1.densityCurve, outStart, 'density', t1.densityRisk || 0.35);
        const inDensity = this.valueAtCurve(t2.densityCurve, inStart, 'density', t2.densityRisk || 0.35);
        const outVocal = this.valueAtCurve(t1.vocalCurve, outStart, 'vocalLikelihood', t1.vocalRisk || 0.25);
        const inVocal = this.valueAtCurve(t2.vocalCurve, inStart, 'vocalLikelihood', t2.vocalRisk || 0.25);
        const densityPenalty = Math.min(outDensity, inDensity) * 0.18;
        const vocalPenalty = Math.min(outVocal, inVocal) * 0.26;
        const outGrid = Math.abs(outEnd - this.nearestGridTime(t1, outEnd, true));
        const inGrid = Math.abs(inStart - this.nearestGridTime(t2, inStart, true));
        const gridScore = clamp01(1 - Math.min(1, (outGrid + inGrid) / Math.max(0.25, phrase)));
        const downbeatBonus = ((t1.beatGrid?.downbeatConfidence || 0) + (t2.beatGrid?.downbeatConfidence || 0)) * 0.08;
        const energyFlow = clamp01(1 - Math.abs((Number(t1.energy)||5) - (Number(t2.energy)||5)) / 8);
        const sectionBonus = clamp01(((t1.analysisConfidence?.sections || 0.65) + (t2.analysisConfidence?.sections || 0.65)) / 2) * 0.12;
        const riskPenalty = (risk.overallRisk || 0) * 0.18;
        const score = clamp01(0.40 + gridScore * 0.25 + energyFlow * 0.15 + downbeatBonus + sectionBonus - densityPenalty - vocalPenalty - riskPenalty);
        const candidate = { outStart, outEnd, inStart, inEnd, overlapDuration: overlap, confidence: score, reason: 'Optimized for bar alignment, lower density/vocal overlap, and smoother energy flow' };
        if (!best || candidate.confidence > best.confidence) best = candidate;
      });
    });

    if (!best) {
      const outEnd = Math.max(0, getTrackMixStart(t1) + getTrackMixDuration(t1));
      best = { outStart: Math.max(0, outEnd - overlap), outEnd, inStart: getTrackMixStart(t2), inEnd: getTrackMixStart(t2) + overlap, overlapDuration: overlap, confidence: 0.35, reason: 'Fallback optimized timing based on current mix points' };
    }
    return best;
  },

  suggestTransitionDuration(type, risk, t1, t2) {
    const beatSec = 60 / (Number(t1?.bpm) || 120);
    const phrase = Number(t1?.phraseInterval) || beatSec * 32;
    const short = Math.max(beatSec, Math.min(phrase * 0.25, beatSec * 8));
    const medium = Math.max(beatSec * 8, Math.min(phrase * 0.75, beatSec * 32));
    const long = Math.max(beatSec * 16, Math.min(phrase * 2, beatSec * 64));

    let duration;
    switch (type) {
      case 'Long Crossfade': duration = long; break;
      case 'Slow Fade': duration = Math.max(medium, Math.min(long, beatSec * 48)); break;
      case 'Crossfade': duration = risk.overallRisk > 0.45 ? medium : Math.min(long, beatSec * 32); break;
      case 'EQ Swap':
      case 'Bass Swap': duration = medium; break;
      case 'Filter Sweep': duration = (risk.category === 'energyJump' || risk.category === 'denseVocalConflict') ? medium : short * 1.5; break;
      case 'Echo Out':
      case 'Reverse Echo':
      case 'Vocal Echo': duration = (risk.category === 'energyDrop' || risk.category === 'denseVocalConflict') ? medium : short * 1.5; break;
      case 'Loop Out':
      case 'Stutter Cut': duration = short * 1.5; break;
      case 'Drop Swap': duration = medium; break;
      case 'Hard Cut':
      case 'Power Cut': duration = beatSec; break;
      default: duration = medium;
    }

    const maxUseful = Math.max(beatSec, Math.min(getTrackMixDuration(t1) * 0.45, getTrackMixDuration(t2) * 0.60));
    return Math.max(beatSec * 0.5, Math.min(duration, maxUseful));
  },

  suggestTransition(t1, t2, preferSmooth = true) {
    const baseScore = this.compatibility(t1, t2);
    const risk = this.analyzeTransitionRisk(t1, t2);
    const eDiff = risk.energyDiff;
    const guardSmooth = isFullSongGuardOn();
    let type = 'Crossfade';
    let desc = 'Standard controlled blend';

    switch (risk.category) {
      case 'safeBlend':
        if (preferSmooth && risk.keyCompat >= 0.95 && baseScore > 0.85) {
          type = 'Long Crossfade';
          desc = 'Seamless long blend for highly compatible tracks';
        } else if (preferSmooth && baseScore > 0.78) {
          // High-energy dancefloor: use bass swap for variety when both are hot
          if (Number(t1.energy) >= 7 && Number(t2.energy) >= 7) {
            type = 'Bass Swap';
            desc = 'Bass-swap blend for high-energy compatible tracks';
          } else {
            type = 'EQ Swap';
            desc = 'Smooth frequency-managed blend';
          }
        } else {
          type = 'Crossfade';
          desc = 'Smooth harmonic volume blend';
        }
        break;

      case 'denseVocalConflict':
        if (risk.vocalConflictRisk >= risk.densityConflictRisk && risk.vocalConflictRisk > 0.45) {
          // Alternate echo flavours when vocal-heavy to avoid monotony
          type = (Math.abs(eDiff) < 0.8 && risk.vocalConflictRisk < 0.70) ? 'Reverse Echo' : 'Vocal Echo';
          desc = type === 'Reverse Echo' ? 'Reverse echo masks the vocal overlap with texture' : 'Vocal-aware echo masks a busy vocal overlap';
        } else {
          type = risk.densityConflictRisk > 0.90 ? 'Loop Out' : 'Filter Sweep';
          desc = type === 'Loop Out' ? 'Loop holds the dense texture before the next track' : 'Texture-aware sweep avoids a crowded dense overlap';
        }
        break;

      case 'tempoMismatch':
        if (eDiff >= 2.0 && risk.sectionConf >= 0.65) {
          type = 'Drop Swap';
          desc = 'Phrase reset into a higher-energy section instead of a surprise hard cut';
        } else if (eDiff <= -1.25) {
          type = 'Echo Out';
          desc = 'Echo reset hides the tempo change before the next song enters';
        } else if (risk.keyCompat < 0.45 || risk.keyRisk > 0.55) {
          type = 'Filter Sweep';
          desc = 'Filtered reset masks both tempo and harmonic change';
        } else {
          type = 'Echo Out';
          desc = 'Short echo reset prepares the listener for the different tempo';
        }
        break;

      case 'keyClash':
        if (Math.abs(eDiff) >= 2.0) {
          type = eDiff > 0 ? 'Filter Sweep' : 'Echo Out';
          desc = 'Masking transition to protect against harmonic clash';
        } else if (baseScore > 0.68 && risk.tempoRisk < 0.35 && risk.overallRisk < 0.45) {
          type = 'Crossfade';
          desc = 'Crossfade despite key distance — overall compatibility supports a controlled blend';
        } else if (Number(t1.energy) >= 6 && Number(t2.energy) >= 6) {
          type = 'Bass Swap';
          desc = 'Bass swap masks the harmonic change while keeping energy';
        } else {
          type = 'Filter Sweep';
          desc = 'Filtered reset masks the harmonic change without a surprise hard cut';
        }
        break;

      case 'energyJump':
        if (risk.keyCompat > 0.70 && risk.tempoRisk < 0.45) {
          type = (Number(t1.energy) + Number(t2.energy) > 13) ? 'Power Cut' : 'Filter Sweep';
          desc = type === 'Power Cut' ? 'Power cut lifts energy with intention' : 'Energy lift shaped as an intentional build';
        } else {
          type = (risk.sectionConf >= 0.65 && Math.abs(eDiff) < 3.5) ? 'Loop Out' : 'Drop Swap';
          desc = type === 'Loop Out' ? 'Loop builds tension into the higher-energy drop' : 'Energy lift shaped as an intentional build';
        }
        break;

      case 'energyDrop':
        if (risk.keyCompat > 0.70) {
          type = (Math.abs(eDiff) <= 3.0 && risk.phraseRisk < 0.40) ? 'Reverse Echo' : 'Vocal Echo';
          desc = type === 'Reverse Echo' ? 'Reverse echo softens the energy drop with texture' : 'Cooldown transition that softens the energy drop';
        } else {
          type = (risk.tempoRisk < 0.30 && Math.abs(eDiff) < 3.5) ? 'Stutter Cut' : 'Echo Out';
          desc = type === 'Stutter Cut' ? 'Stutter cut marks the cooldown rhythmically' : 'Cooldown transition that softens the energy drop';
        }
        break;

      case 'lowConfidence':
        if (risk.tempoRisk > 0.55) {
          type = 'Echo Out';
          desc = 'Conservative echo reset because tempo confidence is limited';
        } else if (risk.phraseRisk > 0.60) {
          type = 'Slow Fade';
          desc = 'Longer fade because beat/phrase confidence is limited';
        } else {
          type = 'Slow Fade';
          desc = 'Conservative fade because analysis confidence is limited';
        }
        break;

      default:
        if (baseScore > 0.80 && Math.abs(eDiff) <= 1.5 && risk.tempoRisk < 0.35) {
          // High compatibility: vary between EQ Swap and Bass Swap
          type = (Number(t1.energy) >= 6 && Number(t2.energy) >= 6 && baseScore > 0.88) ? 'Bass Swap' : 'EQ Swap';
          desc = type === 'Bass Swap' ? 'Controlled bass-swap blend for good compatibility' : 'Controlled EQ blend for good compatibility';
        } else if (baseScore < 0.45 || risk.overallRisk > 0.62) {
          if (risk.tempoRisk > 0.50 || risk.keyRisk > 0.55) {
            type = (risk.vocalConflictRisk > 0.40 || risk.densityConflictRisk > 0.50) ? 'Reverse Echo' : 'Filter Sweep';
            desc = type === 'Reverse Echo' ? 'Reverse echo masks the high-risk transition' : 'Masked reset for higher transition risk';
          } else {
            type = (risk.phraseRisk > 0.45 && risk.sectionConf < 0.60) ? 'Stutter Cut' : 'Echo Out';
            desc = type === 'Stutter Cut' ? 'Stutter cut marks the high-risk transition rhythmically' : 'Masked reset for higher transition risk';
          }
        } else {
          // Controlled range: previously always Crossfade — keep conservative (Hard Cut stays manual-only)
          type = 'Crossfade';
          desc = 'Controlled standard blend';
        }
    }

    if (guardSmooth) {
      type = 'Crossfade';
      desc = 'Full-Song Guard forces Crossfade only';
    }

    const duration = this.suggestTransitionDuration(type, risk, t1, t2);
    let adjustedScore = clamp01(baseScore * 0.78 + (1 - risk.overallRisk) * 0.22);
    if (risk.category === 'lowConfidence') adjustedScore = Math.min(adjustedScore, 0.62);
    if (risk.category === 'tempoMismatch') adjustedScore = Math.min(adjustedScore, 0.68);
    if (risk.category === 'keyClash') adjustedScore = Math.min(adjustedScore, 0.70);
    if (risk.category === 'denseVocalConflict') adjustedScore = Math.min(adjustedScore, 0.76);
    const reason = guardSmooth
      ? `${risk.reason} · Full-Song Guard forces Crossfade transitions only`
      : risk.reason;
    return { type, desc, reason, duration, score: adjustedScore, baseScore, risk };
  },

  calculateMixSmoothness(timeline) {
    if (timeline.length < 2) return 0;
    let totalScore = 0;
    let count = 0;
    for (let i = 0; i < timeline.length - 1; i++) {
      const t1 = timeline[i];
      const t2 = timeline[i + 1];
      if (t1.analyzed && t2.analyzed) {
        totalScore += this.compatibility(t1, t2);
        count++;
      }
    }
    return count > 0 ? Math.round((totalScore / count) * 100) : 0;
  },

  autoSort(tracks) {
    const analyzed = tracks.filter(t => t.analyzed);
    if (analyzed.length < 2) return analyzed;

    const matrix = [];
    for (let i = 0; i < analyzed.length; i++) {
      matrix[i] = [];
      for (let j = 0; j < analyzed.length; j++) {
        if (i === j) matrix[i][j] = -1;
        else matrix[i][j] = this.compatibility(analyzed[i], analyzed[j]);
      }
    }

    let startIdx = 0;
    let minEnergy = 11;
    for (let i = 0; i < analyzed.length; i++) {
      if (analyzed[i].energy < minEnergy) {
        minEnergy = analyzed[i].energy;
        startIdx = i;
      }
    }

    const used = new Set([startIdx]);
    const order = [startIdx];
    let current = startIdx;

    while (used.size < analyzed.length) {
      let best = -1;
      // Candidate scores can legitimately drop below -1 (for example, the
      // intentional -2 double-drop penalty when several high-energy tracks
      // are uploaded). Starting at -1 made every candidate lose, truncated
      // the sequence after its first song, and caused Create Mix to discard
      // the rest of a multi-file upload. Any finite candidate must be eligible.
      let bestScore = -Infinity;

      for (let j = 0; j < analyzed.length; j++) {
        if (used.has(j)) continue;
        const t1 = analyzed[current];
        const t2 = analyzed[j];

        const compat = matrix[current][j];
        const position = used.size / analyzed.length;

        let targetEnergy;
        if (position < 0.20) targetEnergy = 2 + position * 15;
        else if (position < 0.40) targetEnergy = 5 + (position - 0.20) * 15;
        else if (position < 0.60) targetEnergy = 8 + (position - 0.40) * 10;
        else if (position < 0.75) targetEnergy = 10 - (position - 0.60) * 6.7;
        else targetEnergy = 9 - (position - 0.75) * 28;

        const energyBonus = 1 - Math.abs(t2.energy - targetEnergy) / 10;
        let doubleDropPenalty = 0;
        if (t1.energy >= 9.5 && t2.energy >= 9.5) doubleDropPenalty = -2.0;
        const artistPenalty = t1.artist === t2.artist ? -0.5 : 0;
        const bpmBonus = this.bpmCompatibility(t1.bpm, t2.bpm) * 0.15;
        const keyBonus = this.keyCompatibility(t1.key, t2.key) * 0.1;

        let lookaheadBonus = 0;
        if (used.size < analyzed.length - 1) {
          let bestNext = 0;
          for (let k = 0; k < analyzed.length; k++) {
            if (!used.has(k) && k !== j && matrix[j][k] > bestNext) bestNext = matrix[j][k];
          }
          lookaheadBonus = bestNext * 0.2;
        }

        const score = compat + energyBonus * 0.35 + artistPenalty + bpmBonus + keyBonus + lookaheadBonus + doubleDropPenalty;

        if (score > bestScore) {
          bestScore = score;
          best = j;
        }
      }

      if (best === -1) break;
      used.add(best);
      order.push(best);
      current = best;
    }

    return order.map(i => analyzed[i]);
  },

  autoSequence(tracks) {
    const sorted = this.autoSort(tracks);
    if (sorted.length < 2) return sorted;

    sorted.forEach((track, i) => {
      const phraseInterval = getTrackPhraseInterval(track);
      const dur = getTrackAudioDuration(track);
      if (i === 0) {
        track.mixStart = 0;
        track.mixDuration = Math.min(track.outroStart || dur, dur);
      } else if (i === sorted.length - 1) {
        track.mixStart = Math.min(track.introEnd || phraseInterval, dur * 0.5);
        track.mixDuration = Math.max(phraseInterval, dur - track.mixStart);
      } else {
        const startPoint = Math.min(track.dropStart && track.dropStart > 0 ? track.dropStart : (track.introEnd || phraseInterval), dur * 0.5);
        track.mixStart = startPoint;
        const endPoint = Math.min(track.outroStart || (dur - phraseInterval), dur);
        track.mixDuration = Math.max(phraseInterval, endPoint - startPoint);
      }
      track.mixStart = Math.max(0, Math.min(track.mixStart, dur - 1));
      track.mixDuration = Math.max(phraseInterval, Math.min(track.mixDuration, dur - track.mixStart));
      const phrases = Math.max(1, Math.round(track.mixDuration / phraseInterval));
      track.mixDuration = Math.min(dur - track.mixStart, phrases * phraseInterval);
      if (track.mixDuration <= 0) {
        track.mixStart = 0;
        track.mixDuration = dur;
      }
      if (dur >= 45 && track.mixDuration <= 24 && !track.mixOverride) {
        track.mixStart = 0;
        track.mixDuration = dur;
      }
      clampTrackMixTiming(track);
    });

    return sorted;
  }
};
window.MixMindCanonicalAIEngine=AIEngine;window.AIEngine=AIEngine;window.isFullSongGuardOn=function(){try{return localStorage.getItem('mm.songGuard')!=='0'}catch(_){return true}};
})();
