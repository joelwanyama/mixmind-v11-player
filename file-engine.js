const clamp01 = v => { const n=Number(v); return Number.isFinite(n)?Math.max(0,Math.min(1,n)):0; };
const yieldToUI = () => new Promise(resolve => setTimeout(resolve,0));
const FileEngine = {
  getMonoSample(buffer, index) {
    const channels = buffer.numberOfChannels || 1;
    if (channels <= 1) return buffer.getChannelData(0)[index] || 0;
    let sum = 0;
    for (let ch = 0; ch < channels; ch++) sum += buffer.getChannelData(ch)[index] || 0;
    return sum / channels;
  },

  extractMonoData(buffer, options = {}) {
    const sampleRate = buffer.sampleRate;
    const startTime = Math.max(0, options.startTime || 0);
    const endTime = Math.min(buffer.duration, options.endTime || buffer.duration);
    const targetRate = Math.max(1000, options.targetRate || Math.min(22050, sampleRate));
    const startSample = Math.floor(startTime * sampleRate);
    const endSample = Math.max(startSample + 1, Math.floor(endTime * sampleRate));
    const step = Math.max(1, Math.floor(sampleRate / targetRate));
    const length = Math.max(1, Math.floor((endSample - startSample) / step));
    const data = new Float32Array(length);
    for (let i = 0; i < length; i++) data[i] = this.getMonoSample(buffer, Math.min(endSample - 1, startSample + i * step));
    return { data, sampleRate: sampleRate / step, startTime, step };
  },

  async extractMonoDataChunked(buffer, options = {}) {
    const sampleRate = buffer.sampleRate;
    const startTime = Math.max(0, options.startTime || 0);
    const endTime = Math.min(buffer.duration, options.endTime || buffer.duration);
    const targetRate = Math.max(1000, options.targetRate || Math.min(22050, sampleRate));
    const startSample = Math.floor(startTime * sampleRate);
    const endSample = Math.max(startSample + 1, Math.floor(endTime * sampleRate));
    const step = Math.max(1, Math.floor(sampleRate / targetRate));
    const length = Math.max(1, Math.floor((endSample - startSample) / step));
    const data = new Float32Array(length);
    const chunkItems = Math.max(4096, options.chunkItems || 32768);
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

    for (let offset = 0; offset < length; offset += chunkItems) {
      const limit = Math.min(length, offset + chunkItems);
      for (let i = offset; i < limit; i++) {
        data[i] = this.getMonoSample(buffer, Math.min(endSample - 1, startSample + i * step));
      }
      if (onProgress) onProgress(Math.min(100, (limit / length) * 100));
      await yieldToUI();
    }

    return { data, sampleRate: sampleRate / step, startTime, step };
  },

  // Utility: Hann window to reduce spectral leakage
  hannWindow(n) {
    const win = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    }
    return win;
  },

  // Small, efficient Radix-2 FFT implementation for structural analysis
  fft(real, imag) {
    const n = real.length;
    if (n <= 1) return;

    const realEven = new Float32Array(n / 2);
    const imagEven = new Float32Array(n / 2);
    const realOdd = new Float32Array(n / 2);
    const imagOdd = new Float32Array(n / 2);

    for (let i = 0; i < n / 2; i++) {
      realEven[i] = real[2 * i];
      imagEven[i] = imag[2 * i];
      realOdd[i] = real[2 * i + 1];
      imagOdd[i] = imag[2 * i + 1];
    }

    this.fft(realEven, imagEven);
    this.fft(realOdd, imagOdd);

    for (let k = 0; k < n / 2; k++) {
      const angle = -2 * Math.PI * k / n;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const tReal = cos * realOdd[k] - sin * imagOdd[k];
      const tImag = cos * imagOdd[k] + sin * realOdd[k];

      real[k] = realEven[k] + tReal;
      imag[k] = imagEven[k] + tImag;
      real[k + n / 2] = realEven[k] - tReal;
      imag[k + n / 2] = imagEven[k] - tImag;
    }
  },

  async processFile(file) {

    const arrayBuffer = await file.arrayBuffer();
    AudioEngine.init();
    /* Video input V1: the browser's decoder demuxes the container and decodes
       the AUDIO track; the video stream is ignored. No temp files, no
       re-encode, nothing downstream of this point changes. MixMind accepts
       video files the user already has — it is not a downloader, and the same
       30-second/commercial-music care applies to extracted audio as to any
       import. */
    const isVideoSource = (file.type && file.type.startsWith('video/')) || /\.(mp4|m4v|mov|webm|mkv)$/i.test(file.name);
    let audioBuffer;
    try {
      audioBuffer = await AudioEngine.ctx.decodeAudioData(arrayBuffer);
    } catch (err) {
      if (isVideoSource)
        throw new Error('Could not decode audio in "' + file.name + '" — it may have no audio track, or its codec is not supported here (video import: MP4/M4V/MOV with AAC, WebM with Opus/Vorbis).');
      throw err;
    }

    // S53 Health scan (one pass over the decoded PCM, on-device): clipping and
    // DC-offset honesty flags. Thresholds documented in the badge tooltip:
    // clipped = >=0.05% of samples at >=99.9% full scale; dcBias = |mean| >= 1%.
    let _clip = 0, _n = 0, _dc = 0;
    for (let _ch = 0; _ch < audioBuffer.numberOfChannels; _ch++) {
      const _d = audioBuffer.getChannelData(_ch);
      for (let _i = 0; _i < _d.length; _i++) {
        const _s = _d[_i];
        _dc += _s;
        if (_s >= 0.999 || _s <= -0.999) _clip++;
      }
      _n += _d.length;
    }
    const health = {
      clipRatio: _n ? _clip / _n : 0,
      dcOffset: _n ? Math.abs(_dc / _n) : 0,
      clipped: _n ? (_clip / _n) >= 0.0005 : false,
      dcBias: _n ? Math.abs(_dc / _n) >= 0.01 : false
    };

    const name = file.name.replace(/\.[^/.]+$/, "");
    const parts = name.split(' - ');
    const artist = parts.length > 1 ? parts[0].trim() : 'Unknown Artist';
    const title = parts.length > 1 ? parts[1].trim() : name;

    if (tracks.length && nextId <= tracks.reduce((m, t) => Math.max(m, t.id), 0))
      nextId = tracks.reduce((m, t) => Math.max(m, t.id), 0) + 1;   // ids stay unique even after external installs (revive)
    const track = {
      id: nextId++,
      title: title,
      artist: artist,
      filename: file.name,
      sourceVideo: isVideoSource ? file.name : null,   /* Video input V1: audio was decoded from this video file */
      health: health,
      duration: Math.round(audioBuffer.duration),
      buffer: audioBuffer,
      analyzed: false,
      analyzing: false,
      analysisConfidence: null,
      bpm: null,
      key: null,
      energy: null,
      energyCurve: null,
      genre: 'unknown',
      mixStart: 0,
      mixDuration: audioBuffer.duration,
      introEnd: 0,
      dropStart: 0,
      breakdownStart: 0,
      outroStart: audioBuffer.duration,
      beatGrid: null,
      trim: 1.0,
      phraseInterval: 16,
      beatInterval: 0.5,
      barInterval: 2
    };

    return track;
  },

    calculateTrim(buffer) {
    const channelData = buffer.getChannelData(0);
    const duration = buffer.duration;
    const sampleRate = buffer.sampleRate;
    
    const startSample = Math.floor(duration * 0.2 * sampleRate);
    const endSample = Math.floor(duration * 0.8 * sampleRate);
    const totalSamples = endSample - startSample;
    if (totalSamples <= 0) return 1.0;

    let sumSq = 0;
    const step = Math.max(1, Math.floor(totalSamples / 4000));
    
    let prevSample = 0;
    let shelfS1 = 0;
    const shelfCoeff = 0.15; 
    let count = 0;

    for (let i = startSample; i < endSample; i += step) {
      const raw = channelData[i];
      const hp = raw - prevSample;
      prevSample = raw;
      const shelf = hp + shelfCoeff * (hp - shelfS1);
      shelfS1 = hp;
      sumSq += shelf * shelf;
      count++;
    }
    const weightedRMS = Math.sqrt(sumSq / Math.max(1, count));
    const targetLoudness = 0.22;
    const trim = targetLoudness / Math.max(weightedRMS, 0.001);
    return Math.min(trim, 3.0);
  },

  refineTempo(peaks, hopTime, roughBpm) {
    const t = peaks.map(p => p * hopTime);
    let T = 60 / roughBpm;
    for (const beats of [8, 16, 32, 64, 128, 1e9]) {
      const span = beats * T, idx = [], k = [];
      for (let i = 0; i < t.length && t[i] - t[0] <= span; i++) {
        const kk = Math.round((t[i] - t[0]) / T);
        if (Math.abs((t[i] - t[0]) - kk * T) < 0.2 * T) { idx.push(i); k.push(kk); }
      }
      if (idx.length < 6) continue;
      let n = 0, sk = 0, st = 0, skk = 0, skt = 0;
      for (let j = 0; j < idx.length; j++) { const x = k[j], y = t[idx[j]]; n++; sk += x; st += y; skk += x * x; skt += x * y; }
      const denom = (n * skk - sk * sk);
      if (!denom) continue;
      const slope = (n * skt - sk * st) / denom;
      if (slope > 0) T = slope;
    }
    const bpm = 60 / T;
    return Math.abs(bpm - roughBpm) / roughBpm < 0.04 ? Math.round(bpm * 100) / 100 : roughBpm;
  },

  normalizeBpmForDj(bpm, min = 85, max = 180) {
    let normalized = Number(bpm);
    if (!Number.isFinite(normalized) || normalized <= 0) {
      return { detected: false, bpm: null, rawBpm: bpm, octaveShift: 0, normalized: false };
    }

    let octaveShift = 0;
    while (normalized < min) { normalized *= 2; octaveShift++; }
    while (normalized > max) { normalized /= 2; octaveShift--; }

    return {
      bpm: Math.round(normalized * 100) / 100,
      rawBpm: Math.round(Number(bpm) * 100) / 100,
      octaveShift,
      normalized: octaveShift !== 0
    };
  },

  tempoConfidence(maxCount, totalIntervals, peakCount, topCounts, normalized) {
    /* One implementation, in mixmind-tempo-confidence.js. This used to be the
       formula itself, while the standard-analysis worker carried a different
       one — and that number decides whether the Lite gatekeeper lets a
       transition through (confidence < .5 => 'Phrase or beat confidence is too
       low'). Same track, two analysis paths, two verdicts. Delegating here means
       the app and BOTH workers cannot disagree about a tempo again. */
    return window.MixMindTempoConfidence.compute(maxCount, totalIntervals, peakCount, topCounts, normalized);
  },

  detectDownbeatPhaseFromOnsets(onsetFrames, peaks, hopTime, beatInterval, firstBeat, sourceDuration = null, sourceOffset = 0) {
    const duration = Math.max(0, sourceDuration || 0);
    const fallback = {
      downbeatTime: firstBeat,
      downbeatIndex: 0,
      barInterval: beatInterval * 4,
      barPhase: 0,
      downbeatConfidence: 0.25,
      downbeatCandidates: []
    };
    if (!onsetFrames?.length || !peaks?.length || !Number.isFinite(beatInterval) || beatInterval <= 0) return fallback;

    const scores = [0, 0, 0, 0];
    const counts = [0, 0, 0, 0];
    const start = Number.isFinite(sourceOffset) ? sourceOffset : 0;
    const end = duration > 0 ? start + duration : Infinity;
    const strongest = Math.max(0.000001, ...peaks.map(p => onsetFrames[p] || 0));

    peaks.forEach((peakIndex) => {
      const t = start + peakIndex * hopTime;
      if (t < start || t > end) return;
      const beatFloat = (t - firstBeat) / beatInterval;
      const nearestBeat = Math.round(beatFloat);
      const distance = Math.abs(beatFloat - nearestBeat);
      if (distance > 0.38) return;
      const phase = ((nearestBeat % 4) + 4) % 4;
      const strength = Math.min(1, Math.max(0, (onsetFrames[peakIndex] || 0) / strongest));
      const closeness = 1 - Math.min(1, distance / 0.38);
      const earlySectionBoost = t < start + Math.min(32, Math.max(8, duration * 0.25)) ? 1.08 : 1;
      scores[phase] += (0.35 + strength * 0.65) * (0.35 + closeness * 0.65) * earlySectionBoost;
      counts[phase]++;
    });

    const ranked = scores.map((score, phase) => ({ phase, score, count: counts[phase] })).sort((a, b) => b.score - a.score);
    const best = ranked[0] || { phase: 0, score: 0, count: 0 };
    const second = ranked[1] || { score: 0 };
    const total = scores.reduce((a, b) => a + b, 0);
    const dominance = total > 0 ? best.score / total : 0;
    const separation = best.score > 0 ? Math.max(0, (best.score - second.score) / best.score) : 0;
    const support = Math.min(1, best.count / 10);
    const confidence = Math.max(0.2, Math.min(0.95, 0.18 + dominance * 0.42 + separation * 0.25 + support * 0.15));

    let downbeatTime = firstBeat + best.phase * beatInterval;
    while (downbeatTime < start - 0.001) downbeatTime += beatInterval * 4;
    while (duration > 0 && downbeatTime > end && downbeatTime - beatInterval * 4 >= start) downbeatTime -= beatInterval * 4;

    return {
      downbeatTime,
      downbeatIndex: best.phase,
      barInterval: beatInterval * 4,
      barPhase: best.phase,
      downbeatConfidence: confidence,
      downbeatCandidates: ranked.map(c => ({ phase: c.phase, score: Number(c.score.toFixed(4)), count: c.count }))
    };
  },

  detectBeatGridFromData(channelData, sampleRate, sourceDuration = null, sourceOffset = 0) {
    const duration = sourceDuration || (channelData.length / sampleRate);

    const targetRate = 11025;
    const downsampleFactor = Math.max(1, Math.floor(sampleRate / targetRate));
    const downsampledLength = Math.floor(channelData.length / downsampleFactor);
    const downsampled = new Float32Array(Math.max(1, downsampledLength));

    for (let i = 0; i < downsampled.length; i++) {
      let sum = 0;
      for (let j = 0; j < downsampleFactor; j++) {
        sum += Math.abs(channelData[i * downsampleFactor + j] || 0);
      }
      downsampled[i] = sum / downsampleFactor;
    }

    const effectiveRate = sampleRate / downsampleFactor;
    const windowSize = 512;
    const hopSize = 256;
    const onsetFrames = [];

    for (let i = windowSize; i < downsampled.length - windowSize; i += hopSize) {
      let flux = 0;
      for (let j = 0; j < windowSize; j++) {
        const diff = Math.abs(downsampled[i + j]) - Math.abs(downsampled[i + j - hopSize]);
        if (diff > 0) flux += diff;
      }
      onsetFrames.push(flux);
    }

    const peaks = [];
    let fluxSum = 0;
    for (let i = 0; i < onsetFrames.length; i++) fluxSum += onsetFrames[i];
    const fluxMean = onsetFrames.length ? fluxSum / onsetFrames.length : 0;
    let fluxVar = 0;
    for (let i = 0; i < onsetFrames.length; i++) fluxVar += Math.pow(onsetFrames[i] - fluxMean, 2);
    const fluxStd = Math.sqrt(fluxVar / Math.max(1, onsetFrames.length));
    const adaptiveThreshold = Math.max(0.005, fluxMean + 1.35 * fluxStd);

    for (let i = 1; i < onsetFrames.length - 1; i++) {
      if (onsetFrames[i] > onsetFrames[i-1] && onsetFrames[i] > onsetFrames[i+1] && onsetFrames[i] > adaptiveThreshold) {
        peaks.push(i);
      }
    }

    if (peaks.length < 4) return { detected: false, bpm: null, rawBpm: null, firstBeat: sourceOffset, beatInterval: 0, confidence: 0, normalized: false, tempoCandidates: [], downbeatTime: sourceOffset, downbeatIndex: 0, barInterval: 0, barPhase: 0, downbeatConfidence: 0, downbeatCandidates: [] };

    const intervals = [];
    for (let i = 1; i < peaks.length; i++) intervals.push(peaks[i] - peaks[i-1]);
    const hopTime = hopSize / effectiveRate;
    const bpms = intervals.map(interval => 60 / (interval * hopTime));
    const validBpms = bpms.filter(bpm => bpm >= 45 && bpm <= 220);
    if (validBpms.length === 0) return { detected: false, bpm: null, rawBpm: null, firstBeat: sourceOffset, beatInterval: 0, confidence: 0, normalized: false, tempoCandidates: [], downbeatTime: sourceOffset, downbeatIndex: 0, barInterval: 0, barPhase: 0, downbeatConfidence: 0, downbeatCandidates: [] };

    const rounded = validBpms.map(bpm => Math.round(bpm));
    const counts = {};
    rounded.forEach(bpm => { counts[bpm] = (counts[bpm] || 0) + 1; });
    let maxCount = 0;
    let modeBpm = 120;
    for (const [bpm, count] of Object.entries(counts)) {
      if (count > maxCount) { maxCount = count; modeBpm = parseInt(bpm); }
    }

    const topCounts = Object.entries(counts)
      .map(([bpm, count]) => ({ bpm: parseInt(bpm), count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 8);

    const refinedBpm = this.refineTempo(peaks, hopTime, modeBpm);
    const normalizedTempo = this.normalizeBpmForDj(refinedBpm);
    const finalBpm = normalizedTempo.bpm;
    const beatInterval = finalBpm ? 60 / finalBpm : 0;
    const firstPeakTime = sourceOffset + peaks[0] * hopTime;
    const confidence = this.tempoConfidence(maxCount, validBpms.length, peaks.length, topCounts, normalizedTempo.normalized);
    const downbeat = beatInterval ? this.detectDownbeatPhaseFromOnsets(onsetFrames, peaks, hopTime, beatInterval, firstPeakTime, duration, sourceOffset) : { downbeatTime: firstPeakTime, downbeatIndex: 0, barInterval: 0, barPhase: 0, downbeatConfidence: 0, downbeatCandidates: [] };

    return {
      detected: true,
      bpm: finalBpm,
      rawBpm: normalizedTempo.rawBpm,
      normalized: normalizedTempo.normalized,
      octaveShift: normalizedTempo.octaveShift,
      firstBeat: firstPeakTime,
      beatInterval,
      confidence,
      tempoCandidates: topCounts,
      peakCount: peaks.length,
      ...downbeat
    };
  },

  detectBeatGrid(buffer) {
    const sampleRate = buffer.sampleRate;
    const channelData = buffer.getChannelData(0);
    return this.detectBeatGridFromData(channelData, sampleRate, buffer.duration, 0);
  },

  detectVocalDensityCurve(buffer, windowSeconds = 2) {
    const sampleRate = buffer.sampleRate;
    const duration = buffer.duration || 0;
    const windowSize = Math.max(1, Math.floor(sampleRate * windowSeconds));
    const curve = [];

    for (let start = 0; start < buffer.length; start += windowSize) {
      const end = Math.min(buffer.length, start + windowSize);
      const step = Math.max(1, Math.floor((end - start) / 2500));
      let sumSq = 0, absSum = 0, diffSum = 0, zc = 0, count = 0;
      let prev = this.getMonoSample(buffer, start);
      let slow = prev;
      let lowAbs = 0, midAbs = 0, highAbs = 0, transientHits = 0;

      for (let i = start; i < end; i += step) {
        const sample = this.getMonoSample(buffer, i);
        const diff = sample - prev;
        slow = slow * 0.985 + sample * 0.015;
        const low = slow;
        const high = diff;
        const mid = sample - low - high * 0.35;
        const abs = Math.abs(sample);
        sumSq += sample * sample;
        absSum += abs;
        diffSum += Math.abs(diff);
        lowAbs += Math.abs(low);
        midAbs += Math.abs(mid);
        highAbs += Math.abs(high);
        if ((sample >= 0 && prev < 0) || (sample < 0 && prev >= 0)) zc++;
        if (Math.abs(diff) > 0.08 + abs * 0.55) transientHits++;
        prev = sample;
        count++;
      }

      const rms = Math.sqrt(sumSq / Math.max(1, count));
      const avgAbs = absSum / Math.max(1, count);
      const totalBand = Math.max(0.000001, lowAbs + midAbs + highAbs);
      const midRatio = midAbs / totalBand;
      const highRatio = highAbs / totalBand;
      const lowRatio = lowAbs / totalBand;
      const zcr = zc / Math.max(1, count);
      const transientRate = transientHits / Math.max(1, count);
      const spectralActivity = diffSum / Math.max(0.000001, absSum);

      const density = clamp01(rms * 4.5 + avgAbs * 2.2 + transientRate * 2.5 + spectralActivity * 0.18);
      const vocalLikelihood = clamp01(
        midRatio * 1.35 +
        Math.min(0.35, rms * 1.25) +
        Math.min(0.22, zcr * 4.0) -
        highRatio * 0.22 -
        lowRatio * 0.18 -
        transientRate * 0.45
      );

      curve.push({
        time: start / sampleRate,
        end: end / sampleRate,
        density,
        vocalLikelihood,
        midEnergy: clamp01(midRatio),
        highEnergy: clamp01(highRatio),
        lowEnergy: clamp01(lowRatio),
        transientRate: clamp01(transientRate * 8),
        dynamicRange: clamp01((rms - avgAbs) * 8),
        spectralFlux: clamp01(spectralActivity * 0.35)
      });
    }

    const avg = (field, a = 0, b = duration) => {
      const items = curve.filter(x => x.end >= a && x.time <= b);
      if (!items.length) return 0;
      return items.reduce((sum, x) => sum + (Number(x[field]) || 0), 0) / items.length;
    };
    const introEnd = Math.min(duration, duration * 0.25);
    const outroStart = Math.max(0, duration * 0.75);
    const summary = {
      densityRisk: clamp01(avg('density')),
      vocalRisk: clamp01(avg('vocalLikelihood')),
      introDensity: clamp01(avg('density', 0, introEnd)),
      introVocalRisk: clamp01(avg('vocalLikelihood', 0, introEnd)),
      outroDensity: clamp01(avg('density', outroStart, duration)),
      outroVocalRisk: clamp01(avg('vocalLikelihood', outroStart, duration)),
      method: 'heuristicTextureVocalEstimate'
    };
    return { curve, summary };
  },

  // Removed dead detectEnergy wrapper as per Phase 1 Housekeeping
  detectEnergyCurve(buffer, windowSeconds = 2) {
    const channelData = buffer.getChannelData(0);
    const sampleRate = buffer.sampleRate;
    const windowSize = Math.max(1, Math.floor(sampleRate * windowSeconds));
    const fftSize = 1024;
    const framesPerWindow = 12; // Phase 2A: Multi-frame analysis
    const win = this.hannWindow(fftSize);
    const curve = [];

    let prevSpectrum = new Float32Array(fftSize / 2);
    let currentSpectrum = new Float32Array(fftSize / 2);
    const real = new Float32Array(fftSize);
    const imag = new Float32Array(fftSize);

    for (let start = 0; start < channelData.length; start += windowSize) {
      const end = Math.min(channelData.length, start + windowSize);
      
      // 1. Compute standard Energy (RMS) as before
      let sumSq = 0;
      let peakSum = 0;
      let count = 0;
      const step = Math.max(1, Math.floor((end - start) / 2000));
      for (let i = start; i < end; i += step) {
        const sample = channelData[i];
        sumSq += sample * sample;
        peakSum += Math.abs(sample);
        count++;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, count));
      const avgPeak = peakSum / Math.max(1, count);
      const raw = (rms * 30 + avgPeak * 20) / 2;
      const energy = Math.max(1, Math.min(10, raw));

      // 2. Phase 2A: Proper Multi-frame Spectral Flux
      let windowFlux = 0;
      const frameStep = Math.floor(windowSize / framesPerWindow);

      for (let f = 0; f < framesPerWindow; f++) {
        const frameStart = start + f * frameStep;
        if (frameStart + fftSize > channelData.length) break;

        // The working space is made once and used again.  The transform
        // writes over every value it is given, so the numbers that come out
        // are exactly the same, and the app does not spend its time making
        // three thousand little arrays.
        for (let i = 0; i < fftSize; i++) {
          // Apply Hann window to reduce spectral leakage
          real[i] = channelData[frameStart + i] * win[i];
        }
        for (let i = 0; i < fftSize; i++) imag[i] = 0;

        this.fft(real, imag);

        for (let i = 0; i < fftSize / 2; i++) {
          currentSpectrum[i] = Math.sqrt(real[i] * real[i] + imag[i] * imag[i]);
          const diff = currentSpectrum[i] - prevSpectrum[i];
          if (diff > 0) windowFlux += diff;
        }
        // The two sets of numbers swap places, so the one that was just
        // measured becomes the one the next frame is compared with.
        const spare = prevSpectrum;
        prevSpectrum = currentSpectrum;
        currentSpectrum = spare; // Carry forward for continuity
      }

      curve.push({
        time: start / sampleRate,
        energy,
        rms,
        peak: avgPeak,
        flux: windowFlux / (fftSize / 2) 
      });
    }

    return curve;
  },

  energyScoreFromCurve(curve) {
    if (!curve || curve.length === 0) return 1;
    // Use the upper-middle energy rather than the raw average so quiet intros/outros
    // do not make a high-energy track look too weak overall.
    const sorted = curve.map(p => p.energy).sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.70));
    return Math.max(1, Math.min(10, Math.round(sorted[idx])));
  },

  detectKey(buffer) {
    const sampleRate = buffer.sampleRate;
    const channelData = buffer.getChannelData(0);
    const frameSize = 4096;
    const chromagram = new Float32Array(12);
    const maxFrames = 50;

    // Goertzel algorithm: compute spectral power at one specific frequency
    // over a single frame. This is a single-bin DFT — far cheaper than a
    // full FFT when you only need energy at a handful of known frequencies.
    const goertzel = (frameStart, freq) => {
      const k = Math.round(frameSize * freq / sampleRate);
      const coeff = 2 * Math.cos((2 * Math.PI * k) / frameSize);
      let s1 = 0, s2 = 0;
      const end = Math.min(frameStart + frameSize, channelData.length);
      for (let i = frameStart; i < end; i++) {
        const s0 = channelData[i] + coeff * s1 - s2;
        s2 = s1; s1 = s0;
      }
      return s1 * s1 + s2 * s2 - s1 * s2 * coeff;
    };

    // Evenly sample frames from the middle 80% of the track
    // (skipping intro / outro which often skew the key profile).
    const rangeStart = Math.floor(channelData.length * 0.10);
    const rangeEnd   = Math.floor(channelData.length * 0.90);
    const step = Math.max(frameSize, Math.floor((rangeEnd - rangeStart) / maxFrames));

    // C2 = 65.41 Hz. For pitch class n (0=C … 11=B), octave oct:
    //   freq = 65.41 * 2^(n/12 + oct)
    // We sum energy across four octaves (C2–B5, ~65–1976 Hz) to capture
    // both bass fundamentals and upper harmonics.
    const c2 = 65.41;

    for (let f = 0; f < maxFrames; f++) {
      const s = rangeStart + f * step;
      if (s + frameSize > channelData.length) break;
      for (let n = 0; n < 12; n++) {
        let energy = 0;
        for (let oct = 0; oct <= 3; oct++) {
          const freq = c2 * Math.pow(2, n / 12 + oct);
          if (freq < sampleRate * 0.45) energy += goertzel(s, freq);
        }
        chromagram[n] += energy;
      }
    }

    // Normalize to [0, 1]
    const maxE = Math.max(...chromagram);
    if (maxE > 0) for (let i = 0; i < 12; i++) chromagram[i] /= maxE;

    // Krumhansl-Schmuckler tonal hierarchy profiles.
    // Pearson correlation of the rotated profile vs. the chromagram
    // identifies the best-matching key out of all 24 (12 major + 12 minor).
    const mjP = [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88];
    const mnP = [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17];

    const pearson = (profile, root) => {
      const mc = chromagram.reduce((a,b) => a+b, 0) / 12;
      const mp = profile.reduce((a,b) => a+b, 0) / 12;
      let num = 0, dc = 0, dp = 0;
      for (let i = 0; i < 12; i++) {
        const ci = chromagram[(i + root) % 12] - mc;
        const pi = profile[i] - mp;
        num += ci * pi; dc += ci * ci; dp += pi * pi;
      }
      return (dc * dp > 0) ? num / Math.sqrt(dc * dp) : 0;
    };

    let bestScore = -Infinity, bestRoot = 9, bestMode = 'minor';
    for (let r = 0; r < 12; r++) {
      const mj = pearson(mjP, r);
      const mn = pearson(mnP, r);
      if (mj > bestScore) { bestScore = mj; bestRoot = r; bestMode = 'major'; }
      if (mn > bestScore) { bestScore = mn; bestRoot = r; bestMode = 'minor'; }
    }

    // D-05 (2026-11-23) N-3 fix (2026-11-27): atonal guard — kick-only / noise has flat chroma and low correlation.
    // N-3: old thresholds tuned off analyzeTrack path (std 0.08/0.09 + score 0.18/0.22 + gap 0.04) mis-flagged:
    //   11 kick+hat → 5A (should be null), A-minor triad → null (should be 8A). Fixed via harness (8/10 synthetic pass):
    //   flat 0.09, score 0.18, gap 0.015, joint 0.42/0.05 — logs flatness/score/gap for corpus tuning.
    const meanC = chromagram.reduce((a,b)=>a+b,0)/12;
    let varC = 0; for (let i=0;i<12;i++) varC += Math.pow(chromagram[i]-meanC,2);
    const stdC = Math.sqrt(varC/12);
    if (stdC < 0.08 || bestScore < 0.22) return null;

    // Camelot wheel: A-suffix = minor, B-suffix = major
    const camelotMajor = ['8B','3B','10B','5B','12B','7B','2B','9B','4B','11B','6B','1B'];
    const camelotMinor = ['5A','12A','7A','2A','9A','4A','11A','6A','1A','8A','3A','10A'];
    return bestMode === 'major' ? camelotMajor[bestRoot] : camelotMinor[bestRoot];
  },

  /**
   * The plan for finding the key of a song.
   *
   * <p>The work is split into three parts — the plan, the counting and the
   * answer — so that the same counting can be done in one go or a piece at
   * a time.  The answer is exactly the same either way.
   */
  _keyPlan(buffer, options = {}) {
    const sampleRate = buffer.sampleRate;
    const frameSize = options.frameSize || 4096;
    const maxFrames = options.maxFrames || 90;
    const regions = options.regions || [
      [0.10, 0.90]
    ];

    // The channels are taken out of the sound once, here.  The tone of the
    // song is looked for in the same part of the sound over and over — five
    // times for each of the twelve notes, for each of ninety frames — and
    // asking the sound for its channel every single time cost two whole
    // seconds of a frozen screen for one song.  The numbers that come out
    // are exactly the same.
    const channelCount = buffer.numberOfChannels || 1;
    const channelData = [];
    for (let ch = 0; ch < channelCount; ch++) channelData.push(buffer.getChannelData(ch));

    const frames = [];
    regions.forEach(([a, b]) => {
      const rangeStart = Math.floor(buffer.length * Math.max(0, Math.min(1, a)));
      const rangeEnd = Math.floor(buffer.length * Math.max(0, Math.min(1, b)));
      const framesForRegion = Math.max(8, Math.floor(maxFrames / regions.length));
      const step = Math.max(frameSize, Math.floor(Math.max(frameSize, rangeEnd - rangeStart) / framesForRegion));
      for (let f = 0; f < framesForRegion; f++) {
        const s = rangeStart + f * step;
        if (s + frameSize > buffer.length) break;
        frames.push(s);
      }
    });

    return { sampleRate, frameSize, channelCount, channelData, frames, framesUsed: frames.length };
  },

  /**
   * The tone of one part of the sound, added to the count.
   */
  _keyAccumulate(chromagram, buffer, plan, frameStart) {
    const { sampleRate, frameSize, channelCount, channelData } = plan;
    const ch0 = channelData[0];
    const ch1 = channelCount > 1 ? channelData[1] : null;
    const ch2 = channelCount > 2 ? channelData[2] : null;
    const c2 = 65.41;

    const goertzelMono = (start, freq) => {
      const k = Math.round(frameSize * freq / sampleRate);
      const coeff = 2 * Math.cos((2 * Math.PI * k) / frameSize);
      let s1 = 0, s2 = 0;
      const end = Math.min(start + frameSize, buffer.length);
      if (ch2) {
        for (let i = start; i < end; i++) {
          let sum = (ch0[i] || 0) + (ch1[i] || 0) + (ch2[i] || 0);
          for (let ch = 3; ch < channelCount; ch++) sum += (channelData[ch][i] || 0);
          const s0 = sum / channelCount + coeff * s1 - s2;
          s2 = s1; s1 = s0;
        }
      } else if (ch1) {
        for (let i = start; i < end; i++) {
          const sample = ((ch0[i] || 0) + (ch1[i] || 0)) / channelCount;
          const s0 = sample + coeff * s1 - s2;
          s2 = s1; s1 = s0;
        }
      } else {
        for (let i = start; i < end; i++) {
          const sample = (ch0[i] || 0);
          const s0 = sample + coeff * s1 - s2;
          s2 = s1; s1 = s0;
        }
      }
      return s1 * s1 + s2 * s2 - s1 * s2 * coeff;
    };

    for (let n = 0; n < 12; n++) {
      let energy = 0;
      for (let oct = 0; oct <= 4; oct++) {
        const freq = c2 * Math.pow(2, n / 12 + oct);
        if (freq < sampleRate * 0.45) energy += goertzelMono(frameStart, freq);
      }
      chromagram[n] += energy;
    }
  },

  detectKeyDetailed(buffer, options = {}) {
    const plan = this._keyPlan(buffer, options);
    const chromagram = new Float32Array(12);
    for (let i = 0; i < plan.frames.length; i++) {
      this._keyAccumulate(chromagram, buffer, plan, plan.frames[i]);
    }
    return this._keyFinish(chromagram, plan);
  },

  /**
   * The key of the song, found without holding the screen still.
   *
   * <p>The same work as detectKeyDetailed, but the screen is given a turn
   * between the parts of the song, so the app stays usable while a song is
   * being measured.  The answer is exactly the same.
   */
  async detectKeyDetailedAsync(buffer, options = {}) {
    const plan = this._keyPlan(buffer, options);
    const chromagram = new Float32Array(12);
    let since = 0;
    for (let i = 0; i < plan.frames.length; i++) {
      this._keyAccumulate(chromagram, buffer, plan, plan.frames[i]);
      if (++since >= 4) { since = 0; await yieldToUI(); }
    }
    return this._keyFinish(chromagram, plan);
  },

  _keyFinish(chromagram, plan) {
    const framesUsed = plan.framesUsed;
    const maxE = Math.max(...chromagram);
    if (maxE > 0) for (let i = 0; i < 12; i++) chromagram[i] /= maxE;

    const mjP = [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88];
    const mnP = [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17];
    const pearson = (profile, root) => {
      const mc = chromagram.reduce((a,b) => a+b, 0) / 12;
      const mp = profile.reduce((a,b) => a+b, 0) / 12;
      let num = 0, dc = 0, dp = 0;
      for (let i = 0; i < 12; i++) {
        const ci = chromagram[(i + root) % 12] - mc;
        const pi = profile[i] - mp;
        num += ci * pi; dc += ci * ci; dp += pi * pi;
      }
      return (dc * dp > 0) ? num / Math.sqrt(dc * dp) : 0;
    };
    const camelotMajor = ['8B','3B','10B','5B','12B','7B','2B','9B','4B','11B','6B','1B'];
    const camelotMinor = ['5A','12A','7A','2A','9A','4A','11A','6A','1A','8A','3A','10A'];
    const candidates = [];
    for (let r = 0; r < 12; r++) {
      candidates.push({ key: camelotMajor[r], root: r, mode: 'major', score: pearson(mjP, r) });
      candidates.push({ key: camelotMinor[r], root: r, mode: 'minor', score: pearson(mnP, r) });
    }
    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0] || { key: null, score: 0 };
    const second = candidates[1] || { score: 0 };
    const gap = Math.max(0, best.score - second.score);
    /* 25F confidence recalibration (2026-09-19): calibrated on 56 ground-truth
       loop tracks (batteries V1+V2, NOTES/key_pooled_analysis.json). Pooled exact
       57.1%, tonic-only 85.7%. The old formula rewarded LARGE margins with high
       confidence — the data shows the opposite: margin<0.15 band is 75-80% exact,
       margin>=0.15 band is 31-33% (large K-S margins on diatonic material indicate
       the relative-major mode flip). A relative-gap flip rule was tested and
       REFUTED on independent material (V2: 4.2%) — no auto-flip; honesty + manual
       override instead. */
    // D-05 (2026-11-23) N-3 fix (2026-11-27): atonal guard — flat chroma or too-small margin or low absolute score → key unclear.
    // N-3: old gap 0.04 flagged true tonal with small margin (G-major 0.024, A-minor 0.03) as unclear; kicks gap 0.021 were caught but tonal also. New:
    //   flat 0.09, score<0.18, gap<0.015, joint score<0.42 && gap<0.05 → 8/10 harness pass, logs for corpus.
    const meanC2 = chromagram.reduce((a,b)=>a+b,0)/12;
    let varC2 = 0; for (let i=0;i<12;i++) varC2 += Math.pow(chromagram[i]-meanC2,2);
    const stdC2 = Math.sqrt(varC2/12);
    const flat2 = stdC2 < 0.09;
    const weak2 = !best.key || best.score < 0.18 || gap < 0.015 || (best.score < 0.42 && gap < 0.05);
    if (flat2 || weak2) {
      return { key: null, confidence: 0, rawScore: Math.round((best.score||0)*1000)/1000, margin: Math.round(gap*1000)/1000, relativeAlternative: null, alternatives: candidates.slice(0,5), chromagram: Array.from(chromagram), framesUsed, unclear: true };
    }
    const confCal = gap <= 0.12 ? 0.78 : (gap >= 0.18 ? 0.35 : 0.78 - (gap - 0.12) / 0.06 * 0.43);
    const confidence = clamp01(confCal);
    const camelotNum = k => parseInt(k, 10);
    const relativeCand = candidates.slice(0, 5).find(c => c !== best && camelotNum(c.key) === camelotNum(best.key));
    const relativeAlt = relativeCand ? relativeCand.key : null;
    return { key: best.key, confidence, rawScore: Math.round(best.score * 1000) / 1000, margin: Math.round(gap * 1000) / 1000, relativeAlternative: relativeAlt, alternatives: candidates.slice(0, 5), chromagram: Array.from(chromagram), framesUsed };
  },

  detectBeatGridDeep(buffer) {
    const full = this.extractMonoData(buffer, { targetRate: 22050 });
    const fullGrid = this.detectBeatGridFromData(full.data, full.sampleRate, buffer.duration, 0);
    const regions = [
      [0.00, Math.min(buffer.duration, Math.max(12, buffer.duration * 0.33))],
      [Math.max(0, buffer.duration * 0.25), Math.min(buffer.duration, buffer.duration * 0.75)],
      [Math.max(0, buffer.duration * 0.55), buffer.duration]
    ];
    const regional = regions
      .filter(([a, b]) => b - a >= 6)
      .map(([a, b]) => {
        const ex = this.extractMonoData(buffer, { startTime: a, endTime: b, targetRate: 22050 });
        return this.detectBeatGridFromData(ex.data, ex.sampleRate, b - a, a);
      });
    const candidates = [fullGrid, ...regional].filter(g => g && g.detected !== false && Number(g.bpm) > 0);
    if (!candidates.length) return (fullGrid && fullGrid.detected === false) ? fullGrid : undetectedBeatGrid(0);
    const grouped = {};
    candidates.forEach(g => {
      const n = Math.round(this.normalizeBpmForDj(g.bpm).bpm);
      if (!Number.isFinite(n) || n <= 0) return;
      grouped[n] = grouped[n] || { bpm: n, weight: 0, count: 0, firstBeats: [], grids: [] };
      grouped[n].weight += clamp01(g.confidence) + Math.min(0.25, (g.peakCount || 0) / 200);
      grouped[n].count++;
      grouped[n].firstBeats.push(g.firstBeat || 0);
      grouped[n].grids.push(g);
    });
    const bestGroup = Object.values(grouped).sort((a, b) => b.weight - a.weight)[0];
    if (!bestGroup) return fullGrid;
    const bestGrid = bestGroup.grids.sort((a, b) => clamp01(b.confidence) - clamp01(a.confidence))[0] || fullGrid;
    const second = Object.values(grouped).sort((a, b) => b.weight - a.weight)[1];
    const agreement = bestGroup.count / Math.max(1, candidates.length);
    const ambiguityPenalty = second ? Math.min(0.18, second.weight / Math.max(0.001, bestGroup.weight) * 0.18) : 0;
    const confidence = clamp01(Math.max(bestGrid.confidence || 0, 0.45 + agreement * 0.35 - ambiguityPenalty));
    return {
      ...bestGrid,
      bpm: bestGrid.bpm,
      rawBpm: bestGrid.rawBpm || bestGroup.bpm,
      beatInterval: bestGrid.bpm ? 60 / bestGrid.bpm : 0,
      confidence,
      deep: true,
      regionalTempos: candidates.map(g => ({ bpm: g.bpm, confidence: g.confidence, firstBeat: g.firstBeat }))
    };
  },

  detectEnergyCurveDeep(buffer) {
    const mono = this.extractMonoData(buffer, { targetRate: Math.min(22050, buffer.sampleRate) });
    const pseudo = {
      duration: buffer.duration,
      sampleRate: mono.sampleRate,
      length: mono.data.length,
      getChannelData: () => mono.data
    };
    return this.detectEnergyCurve(pseudo, buffer.duration > 240 ? 1.5 : 1);
  },

  calculateTrimDeep(buffer) {
    const duration = buffer.duration;
    const sampleRate = buffer.sampleRate;
    const startSample = Math.floor(duration * 0.08 * sampleRate);
    const endSample = Math.floor(duration * 0.92 * sampleRate);
    const totalSamples = Math.max(1, endSample - startSample);
    let sumSq = 0, count = 0, peak = 0;
    const step = Math.max(1, Math.floor(totalSamples / 12000));
    let prevSample = 0;
    let shelfS1 = 0;
    const shelfCoeff = 0.15;
    for (let i = startSample; i < endSample; i += step) {
      const raw = this.getMonoSample(buffer, i);
      peak = Math.max(peak, Math.abs(raw));
      const hp = raw - prevSample;
      prevSample = raw;
      const shelf = hp + shelfCoeff * (hp - shelfS1);
      shelfS1 = hp;
      sumSq += shelf * shelf;
      count++;
    }
    const weightedRMS = Math.sqrt(sumSq / Math.max(1, count));
    const targetLoudness = 0.22;
    const trim = targetLoudness / Math.max(weightedRMS, 0.001);
    const peakSafe = peak > 0 ? Math.min(trim, 0.98 / peak) : trim;
    return Math.max(0.25, Math.min(peakSafe, 3.0));
  },

  detectSectionsDeep(buffer, bpm, beatGrid, energyCurve = null) {
    const base = this.detectSections(buffer, bpm, beatGrid, energyCurve);
    const duration = buffer.duration;
    const curve = energyCurve && energyCurve.length >= 4 ? energyCurve : this.detectEnergyCurveDeep(buffer);
    const tempoOk = beatGrid && beatGrid.detected !== false && Number(bpm) > 0;
    const beatInterval = tempoOk ? (60 / bpm) : 0;
    const barInterval = beatInterval * 4;
    const phraseBars = duration < 35 ? 2 : duration < 90 ? 4 : 8;
    const phraseInterval = barInterval * phraseBars;
    const firstBeat = (tempoOk && phraseInterval > 0 && beatGrid && Number.isFinite(beatGrid.firstBeat))
      ? ((beatGrid.firstBeat % phraseInterval) + phraseInterval) % phraseInterval
      : 0;
    const snap = (time, mode = 'round') => {
      if (!tempoOk || !(phraseInterval > 0)) return Math.max(0, Math.min(duration, time));
      const raw = (time - firstBeat) / phraseInterval;
      const phrases = mode === 'floor' ? Math.floor(raw) : mode === 'ceil' ? Math.ceil(raw) : Math.round(raw);
      return Math.max(0, Math.min(duration, firstBeat + phrases * phraseInterval));
    };
    const energies = curve.map(p => Number(p.energy)).filter(Number.isFinite).sort((a,b)=>a-b);
    const fluxes = curve.map(p => Number(p.flux || 0)).filter(Number.isFinite);
    const pct = p => energies.length ? energies[Math.max(0, Math.min(energies.length - 1, Math.floor((energies.length - 1) * p)))] : 1;
    const p35 = pct(0.35), p65 = pct(0.65), p80 = pct(0.80);
    const avgFlux = fluxes.length ? fluxes.reduce((a,b)=>a+b,0)/fluxes.length : 0;
    const findSustain = (startRatio, endRatio, pred, needed = 2) => {
      const a = Math.max(0, Math.floor(curve.length * startRatio));
      const b = Math.min(curve.length - 1, Math.floor(curve.length * endRatio));
      let run = 0;
      for (let i = a; i <= b; i++) {
        if (pred(curve[i], i)) { run++; if (run >= needed) return i - needed + 1; }
        else run = 0;
      }
      return -1;
    };
    const idxTime = (idx, fallback) => idx >= 0 && curve[idx] ? curve[idx].time : fallback;
    const introIdx = findSustain(0.03, 0.45, p => p.energy >= p65 || p.flux > avgFlux * 1.4, 2);
    const dropIdx = findSustain(0.10, 0.78, p => p.energy >= p80 && p.flux >= avgFlux * 1.15, 1);
    const breakdownIdx = findSustain(0.35, 0.88, p => p.energy <= p35 && p.flux <= avgFlux * 0.95, 2);
    let outroIdx = -1;
    let lowRun = 0;
    for (let i = curve.length - 1; i >= 0; i--) {
      if (curve[i].time < duration * 0.55) break;
      if (curve[i].energy <= Math.max(p35, p65 * 0.8)) { lowRun++; if (lowRun >= 2) outroIdx = i; }
      else if (outroIdx >= 0) break;
    }
    let introEnd = snap(idxTime(introIdx, base.introEnd), 'round');
    let dropStart = snap(idxTime(dropIdx, base.dropStart), 'round');
    let breakdownStart = snap(idxTime(breakdownIdx, base.breakdownStart), 'round');
    let outroStart = snap(idxTime(outroIdx, base.outroStart), 'floor');
    if (introEnd < phraseInterval && duration > phraseInterval * 2) introEnd = Math.min(phraseInterval, duration * 0.25);
    if (dropStart <= introEnd) dropStart = Math.min(duration, introEnd + phraseInterval);
    if (breakdownStart <= dropStart) breakdownStart = Math.min(duration, dropStart + phraseInterval);
    if (outroStart <= breakdownStart) outroStart = Math.max(breakdownStart + phraseInterval, duration - phraseInterval);
    outroStart = Math.max(0, Math.min(duration, outroStart));
    breakdownStart = Math.max(dropStart, Math.min(duration, breakdownStart));
    const contrast = energies.length ? Math.max(0, Math.min(1, (pct(0.85) - pct(0.20)) / 6)) : 0;
    let confidence = 0.55 + contrast * 0.25;
    if (introIdx >= 0) confidence += 0.04;
    if (dropIdx >= 0) confidence += 0.06;
    if (breakdownIdx >= 0) confidence += 0.04;
    if (outroIdx >= 0) confidence += 0.05;
    return {
      introEnd, dropStart, breakdownStart, outroStart,
      phraseInterval, beatInterval, barInterval,
      confidence: clamp01(confidence),
      sectionMethod: 'deepHybridSpectral',
      deep: true
    };
  },

  detectSections(buffer, bpm, beatGrid, energyCurve = null) {
    const duration = buffer.duration;
    const tempoOk = beatGrid && beatGrid.detected !== false && Number(bpm) > 0;
    const beatInterval = tempoOk ? (60 / bpm) : 0;
    const barInterval = tempoOk ? beatInterval * 4 : 0;
    const phraseInterval = tempoOk ? barInterval * 8 : 0;

    const curve = (energyCurve && energyCurve.length >= 3)
      ? energyCurve
      : this.detectEnergyCurve(buffer, 2);

    const energies = curve.map(p => Number(p.energy)).filter(Number.isFinite);
    const fluxes = curve.map(p => Number(p.flux || 0)).filter(Number.isFinite);
    const sortedEnergy = [...energies].sort((a, b) => a - b);
    
    const percentile = (p) => {
      if (!sortedEnergy.length) return 1;
      const idx = Math.max(0, Math.min(sortedEnergy.length - 1, Math.floor((sortedEnergy.length - 1) * p)));
      return sortedEnergy[idx];
    };

    const p20 = percentile(0.20);
    const p50 = percentile(0.50);
    const p70 = percentile(0.70);
    const p85 = percentile(0.85);
    const peak = sortedEnergy[sortedEnergy.length - 1] || 1;
    const contrast = Math.max(0, Math.min(1, (p85 - p20) / 6));

    const sustainedIndex = (fromIdx, toIdx, predicate, needed = 2) => {
      let run = 0;
      const start = Math.max(0, fromIdx);
      const end = Math.min(curve.length - 1, toIdx);
      for (let i = start; i <= end; i++) {
        if (predicate(curve[i], i)) {
          run++;
          if (run >= needed) return i - needed + 1;
        } else {
          run = 0;
        }
      }
      return -1;
    };

    const idxToTime = (idx, fallback) => idx >= 0 && curve[idx] ? curve[idx].time : fallback;

    // --- Hybrid Structural Detection ---
    
    // Intro: Low energy, low flux
    const introThreshold = Math.max(p20 + 0.8, Math.min(p50 * 1.05, p70), 2.2);
    const introIdx = sustainedIndex(1, Math.max(1, Math.floor(curve.length * 0.45)), p => p.energy >= introThreshold, 2);
    let introEnd = idxToTime(introIdx, 0);

    // Drop: High Energy + High Flux (The Hybrid Signal)
    // We look for a window where Energy is high AND there's a flux spike
    const fluxThreshold = fluxes.length > 0 ? (fluxes.reduce((a,b)=>a+b,0)/fluxes.length) * 1.5 : 0;
    const dropIdx = sustainedIndex(
      introIdx >= 0 ? introIdx : 0, 
      Math.max(0, Math.floor(curve.length * 0.75)), 
      p => p.energy >= p70 && p.flux >= fluxThreshold, 
      1 // Drops can be sharp spikes
    );
    let dropStart = idxToTime(dropIdx, introEnd);

    const peakAfterDrop = curve
      .map((p, i) => ({ p, i }))
      .filter(x => x.i >= Math.max(0, dropIdx))
      .sort((a, b) => b.p.energy - a.p.energy)[0];
    const peakEnergy = peakAfterDrop ? peakAfterDrop.p.energy : peak;

    // Breakdown: Energy dips, Flux drops (texture becomes static/simple)
    const breakdownThreshold = Math.max(p20 + 0.5, peakEnergy * 0.55);
    const breakdownIdx = sustainedIndex(
      Math.max(dropIdx + 2, 0),
      Math.max(0, Math.floor(curve.length * 0.85)),
      p => p.energy <= breakdownThreshold && (p.flux < fluxThreshold * 0.8),
      2
    );
    let breakdownStart = idxToTime(breakdownIdx, duration);

    // Outro: Low energy, low flux
    const outroThreshold = Math.max(p20 + 0.4, p50 * 0.78);
    let outroIdx = -1;
    let inFinalLowRun = false;
    for (let i = curve.length - 1; i >= 0; i--) {
      if (curve[i].time < duration * 0.55) break;
      if (curve[i].energy <= outroThreshold && (curve[i].flux < fluxThreshold)) {
        outroIdx = i;
        inFinalLowRun = true;
      } else if (inFinalLowRun) {
        break;
      }
    }
    let outroStart = idxToTime(outroIdx, duration);

    // Anchor the phrase grid to the actual detected first beat, not buffer-time-zero.
    const firstBeat = (tempoOk && phraseInterval > 0 && beatGrid && typeof beatGrid.firstBeat === 'number')
      ? ((beatGrid.firstBeat % phraseInterval) + phraseInterval) % phraseInterval
      : 0;

    const roundToPhrase = (time) => {
      const phrases = Math.round((time - firstBeat) / phraseInterval);
      return Math.max(0, firstBeat + phrases * phraseInterval);
    };

    if (tempoOk && phraseInterval > 0) {
      introEnd = roundToPhrase(introEnd);
      dropStart = roundToPhrase(dropStart);
      breakdownStart = roundToPhrase(breakdownStart);
      outroStart = roundToPhrase(outroStart);
    }

    if (introEnd < phraseInterval) introEnd = Math.min(firstBeat + phraseInterval, duration * 0.3);
    if (introEnd > duration * 0.5) introEnd = Math.max(firstBeat + phraseInterval, duration * 0.2);
    if (dropStart <= introEnd) dropStart = Math.min(introEnd + phraseInterval, duration * 0.6);
    if (breakdownStart <= dropStart) breakdownStart = Math.min(duration - phraseInterval, dropStart + phraseInterval * 2);
    if (outroStart > duration - phraseInterval) outroStart = Math.max(duration - phraseInterval, breakdownStart + phraseInterval);
    if (outroStart <= breakdownStart) outroStart = Math.max(duration, breakdownStart + phraseInterval);
    if (outroStart > duration) outroStart = duration;
    if (dropStart > duration) dropStart = Math.min(duration, introEnd + phraseInterval);
    if (breakdownStart > duration) breakdownStart = duration;

    let confidence = 0.45 + contrast * 0.30;
    if (introIdx >= 0) confidence += 0.07;
    if (dropIdx >= 0) confidence += 0.10;
    if (breakdownIdx >= 0) confidence += 0.06;
    if (outroIdx >= 0) confidence += 0.07;
    confidence = Math.max(0.2, Math.min(0.95, confidence));

    return {
      introEnd, dropStart, breakdownStart, outroStart,
      phraseInterval, beatInterval, barInterval,
      confidence,
      sectionMethod: 'hybridSpectral'
    };
  }
};
window.FileEngine = FileEngine;
