/**
 * MixMind Flow Shuffle — the planner that gives a shuffle a shape.
 *
 * <p>The shuffle used to be a dice roll: every song was as likely as any
 * other to come next, and a run of an hour had no shape at all.  The owner
 * asked for the opposite: an order that still sounds unplanned but that a
 * listener can sit through, the way a good set is laid out.
 *
 * <p>So the order is worked out rather than thrown.  The planner uses the
 * things that are actually known about the songs:
 *
 * <ul>
 *   <li><strong>the artist does not clump</strong> — the same artist is not
 *       heard again for a while, so the run does not sound like one artist's
 *       record played at random;</li>
 *   <li><strong>the energy has a shape</strong> — the run rises, holds and
 *       comes back down;</li>
 *   <li><strong>the songs that have not been heard come first</strong>,
 *       and the songs heard a moment ago are held back;</li>
 *   <li><strong>the key and the tempo fit</strong> where they were
 *       measured;</li>
 *   <li><strong>a vocal is not followed by a vocal</strong> where the
 *       vocal was measured.</li>
 * </ul>
 *
 * <p>Three rules of the project are kept here without exception:
 *
 * <ol>
 *   <li><strong>Nothing is made up.</strong>  A song whose BPM, key or
 *       energy was never measured does not constrain the plan, and the
 *       reason that is shown never claims a measurement that was not
 *       made.</li>
 *   <li><strong>The same seed always gives the same plan.</strong>  The
 *       randomness comes from a small seeded generator, never from the
 *       clock, so a plan can be repeated and a fault can be looked at.</li>
 *   <li><strong>Every song is used exactly once.</strong>  A song is never
 *       dropped and never played twice in the same plan.</li>
 * </ol>
 *
 * <p>The file is plain script, so it runs in the WebView and in the browser
 * without a build step.
 */
(function () {
  'use strict';

  const VERSION = 1;

  /** How far the energy may move from one song to the next. */
  const ENERGY_STEP = 0.08;

  /** How long "played recently" is. */
  const RECENT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

  /** The tempo window a transition is comfortable in. */
  const TEMPO_WINDOW = 0.06;

  /** Above this a song is counted as carrying a voice. */
  const VOCAL_RISK = 0.5;

  /**
   * A small generator that gives the same numbers for the same seed.
   *
   * @param seed the seed
   * @return a function that gives a number between 0 and 1
   */
  function mulberry32(seed) {
    let t = seed >>> 0;
    return function () {
      t += 0x6D2B79F5;
      let r = Math.imul(t ^ (t >>> 15), t | 1);
      r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  /**
   * A number from a piece of text, so that the same library gives the same
   * seed without the seed being written down anywhere.
   *
   * @param text the text
   * @return a number
   */
  function hashOf(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    }
    return (h >>> 0) & 0x7FFFFFFF;
  }

  /**
   * The name a song is known by, so that two rows of the same song are one
   * song.
   *
   * @param track the song
   * @return the name
   */
  function keyOf(track) {
    if (track.id !== undefined && track.id !== null) return 'id:' + String(track.id);
    if (track.path) return 'path:' + String(track.path);
    return 'name:' + String(track.artist || '') + '/' + String(track.title || '');
  }

  /**
   * The songs, once each.
   *
   * @param tracks the songs
   * @return the songs without a repeat
   */
  function dedupe(tracks) {
    const seen = new Set();
    const out = [];
    for (const track of tracks) {
      if (!track) continue;
      const key = keyOf(track);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(track);
    }
    return out;
  }

  /**
   * How far apart two numbers are, when one of them is not known.
   *
   * @param a the first number
   * @param b the second number
   * @return the distance, or null when a number is missing
   */
  function distance(a, b) {
    if (typeof a !== 'number' || typeof b !== 'number') return null;
    if (!isFinite(a) || !isFinite(b)) return null;
    return Math.abs(a - b);
  }

  /**
   * The number a song carries, when it is a number that was measured.
   *
   * @param value the value
   * @return the number, or null
   */
  function known(value) {
    if (typeof value !== 'number' || !isFinite(value)) return null;
    return value;
  }

  /**
   * The energy wanted at each place of the run.
   *
   * <p>The wave is three movements of the run and three parts of the
   * library.  The run rises through the quietest songs, holds with the
   * loudest, and comes back down through the ones in between.  The library
   * is used once, so the shape holds without a song being asked for twice.
   *
   * <p>A library whose energy was never measured is given no shape at all,
   * because an energy that was not measured is not an energy of zero.
   *
   * @param tracks the songs
   * @param shape 'wave', 'rise' or 'steady'
   * @return the energy wanted at each place, or null where there is none
   */
  function targetEnergies(tracks, shape) {
    const total = tracks.length;
    const out = new Array(total).fill(null);
    const measured = [];
    for (const track of tracks) {
      const value = known(track.energy);
      if (value !== null) measured.push({ track: track, energy: value });
    }
    if (!measured.length || total === 0) return out;
    measured.sort((a, b) => a.energy - b.energy);
    const m = measured.length;

    // The energy of the song at a place in the order of the library.
    const at = (rank) => {
      if (m === 1) return measured[0].energy;
      if (rank <= 0) return measured[0].energy;
      if (rank >= m - 1) return measured[m - 1].energy;
      const low = Math.floor(rank);
      const part = rank - low;
      return measured[low].energy + (measured[low + 1].energy - measured[low].energy) * part;
    };

    if (shape === 'steady') {
      const mid = at((m - 1) / 2);
      for (let i = 0; i < total; i++) out[i] = mid;
      return out;
    }
    if (shape === 'rise') {
      for (let i = 0; i < total; i++) {
        out[i] = at(total === 1 ? 0 : (i / (total - 1)) * (m - 1));
      }
      return out;
    }

    // The wave: the rise, the peak, and the release.
    const rise = Math.max(1, Math.round(total / 3));
    const peak = Math.max(1, Math.round(total / 3));
    const release = Math.max(1, total - rise - peak);
    const third = m / 3;
    for (let i = 0; i < total; i++) {
      if (i < rise) {
        const u = rise === 1 ? 0 : i / (rise - 1);
        out[i] = at(u * third);
      } else if (i < rise + peak) {
        const u = peak === 1 ? 0 : (i - rise) / (peak - 1);
        out[i] = at(2 * third + u * third);
      } else {
        const u = release === 1 ? 1 : (i - rise - peak) / (release - 1);
        out[i] = at(2 * third - u * third);
      }
    }
    return out;
  }

  /**
   * The compatibility of two keys, as the engine reads it.
   *
   * @param a the first key
   * @param b the second key
   * @return the score, between 0 and 1
   */
  function harmonicScore(a, b) {
    try {
      if (window.MixMindEverywhere && typeof window.MixMindEverywhere.evaluateHarmonicScore === 'function') {
        const value = window.MixMindEverywhere.evaluateHarmonicScore(a, b);
        if (typeof value === 'number' && isFinite(value)) return value;
      }
    } catch (e) { /* the engine is not there; the middle ground is used */ }
    return 0.5;
  }

  /**
   * How well known a song is to the listener.
   *
   * @param song the song
   * @param now the time the plan is made
   * @return true when the song has been heard
   */
  function isFamiliar(song, now) {
    const played = known(song.playCount);
    if (played !== null && played >= 3) return true;
    const last = known(song.lastPlayedAt);
    if (last !== null && now - last < 7 * 24 * 60 * 60 * 1000) return true;
    return false;
  }

  /**
   * Plans the run.
   *
   * @param tracks the songs the run is made of
   * @param opts seed, shape, artistGap, maxEnergyStep, recentWindowMs, now,
   *             respectSongGuard and start
   * @return the order, the steps that were taken, the shape and the seed
   */
  function buildPlan(tracks, opts) {
    opts = opts || {};
    const songs = dedupe(Array.isArray(tracks) ? tracks : []);
    if (!songs.length) return { order: [], steps: [], shape: 'wave', seed: 1 };

    const shape = opts.shape === 'rise' || opts.shape === 'steady' || opts.shape === 'wave'
      ? opts.shape
      : 'wave';
    const seed = typeof opts.seed === 'number'
      ? opts.seed
      : hashOf(songs.map((t) => String(t.id)).join(',') + '|' + shape + '|' + (opts.artistGap || ''));
    const random = mulberry32(seed);
    const step = typeof opts.maxEnergyStep === 'number' && opts.maxEnergyStep > 0
      ? opts.maxEnergyStep
      : ENERGY_STEP;
    const now = typeof opts.now === 'number' ? opts.now : Date.now();
    const recentWindow = typeof opts.recentWindowMs === 'number' && opts.recentWindowMs > 0
      ? opts.recentWindowMs
      : RECENT_WINDOW_MS;
    const guard = opts.respectSongGuard !== false;

    // The artist of a song is not heard again for a while.  The rule is
    // limited by how many artists the library has, because a library of
    // three artists cannot keep six artists apart.
    const artists = new Set();
    for (const song of songs) if (song.artist) artists.add(song.artist);
    const wantedGap = typeof opts.artistGap === 'number' && opts.artistGap >= 1
      ? Math.round(opts.artistGap)
      : Math.max(2, Math.round(0.2 * songs.length));
    const gap = Math.min(wantedGap, Math.max(1, artists.size - 1));

    const targets = targetEnergies(songs, shape);
    const shaped = targets.some((value) => value !== null);

    // The song that is playing keeps its place, and the plan is worked out
    // from there.
    const start = opts.start && songs.some((song) => keyOf(song) === keyOf(opts.start))
      ? songs.find((song) => keyOf(song) === keyOf(opts.start))
      : null;

    const remaining = songs.filter((song) => !start || keyOf(song) !== keyOf(start));
    const order = [];
    const steps = [];
    const chosen = [];

    const pick = (song, score, reasons) => {
      order.push(song);
      chosen.push(song);
      steps.push({
        id: song.id,
        score: score,
        reason: describeStep(reasons),
        energy: known(song.energy),
        artist: song.artist || '',
      });
      const at = remaining.indexOf(song);
      if (at >= 0) remaining.splice(at, 1);
    };

    if (start) {
      pick(start, 0, ['the song that is playing']);
    }

    while (remaining.length) {
      const previous = chosen.length ? chosen[chosen.length - 1] : null;
      const place = chosen.length;
      const wanted = targets[place];
      const reasons = [];

      // The songs whose energy is nearest the one wanted are the ones the
      // shape is about.  A song that is far from it is not dropped; it is
      // held back.
      let shapePool = remaining;
      if (shaped && wanted !== null) {
        const near = remaining.filter((song) => {
          const d = distance(song.energy, wanted);
          return d === null || d <= step;
        });
        if (near.length) {
          shapePool = near;
        } else {
          // Nothing can make the small step, so the closest is taken.
          let best = Infinity;
          for (const song of remaining) {
            const d = distance(song.energy, wanted);
            if (d === null) continue;
            if (d < best) best = d;
          }
          if (isFinite(best)) {
            const wide = remaining.filter((song) => {
              const d = distance(song.energy, wanted);
              return d === null || d <= best + step;
            });
            if (wide.length) shapePool = wide;
          }
          reasons.push('the shape could not be made any smaller');
        }
      }

      // The artist is kept apart: the same artist is not heard again
      // inside the gap, and not twice in a row.  The rule is a rule, so
      // when the shape offers no other artist the shape gives way.  The
      // rule is let go only when the library offers nothing else, and then
      // it is said so.
      const insideGap = (song) => {
        if (!song.artist) return false;
        for (let j = chosen.length - 1; j >= 0; j--) {
          if (chosen.length - j > gap) break;
          if (chosen[j].artist === song.artist) return true;
        }
        return false;
      };
      let pool = shapePool.filter((song) => !insideGap(song));
      if (!pool.length) {
        const anywhere = remaining.filter((song) => !insideGap(song));
        if (anywhere.length) {
          pool = anywhere;
          reasons.push('the artist came before the shape');
        } else {
          pool = shapePool;
          reasons.push('the artist could not be kept apart');
        }
      }

      // The same album is not heard twice in a row either.
      const other = pool.filter((song) => !previous || !song.album || !previous.album || song.album !== previous.album);
      if (other.length) {
        pool = other;
      } else {
        reasons.push('the album could not be kept apart');
      }

      let best = null;
      let bestScore = -Infinity;
      let bestReasons = [];
      for (const song of pool) {
        const why = [];
        let score = random() * 0.9;

        // The songs that have not been heard come first, and the songs
        // heard a moment ago are held back harder the earlier they would
        // have come.
        const earlier = 1 - place / Math.max(1, songs.length);
        const played = known(song.playCount);
        const last = known(song.lastPlayedAt);
        if (played === null && last === null) {
          score += 1.5 * (0.5 + 0.5 * earlier);
          why.push('never heard');
        } else if (last !== null && now - last < recentWindow) {
          score -= 1.2 * (0.4 + 0.6 * earlier);
          why.push('heard recently');
        } else if (played !== null && played > 0) {
          score -= 0.25 * Math.min(1, played / 20) * (0.5 + 0.5 * earlier);
        } else {
          score += 1.0 * (0.5 + 0.5 * earlier);
          why.push('never heard');
        }

        // The energy fits the shape of the run.
        const energyDistance = distance(song.energy, wanted);
        if (energyDistance !== null && wanted !== null) {
          score -= energyDistance * 2;
          why.push('fits the shape');
        }

        // The key and the tempo fit the song before it, where they were
        // measured.  A song whose key was never measured does not stand in
        // the way.
        if (previous) {
          const keyA = previous.key;
          const keyB = song.key;
          if (keyA && keyB) {
            const harmony = harmonicScore(keyA, keyB);
            score += (harmony - 0.5) * 2.2;
            if (harmony >= 0.85) why.push('the same key');
          }
          const bpmA = known(previous.bpm);
          const bpmB = known(song.bpm);
          if (bpmA !== null && bpmB !== null && bpmA > 0 && bpmB > 0) {
            const apart = Math.abs(bpmB - bpmA) / bpmA;
            if (apart <= TEMPO_WINDOW) {
              score += 0.8;
              why.push('the same tempo');
            } else if (apart > 0.2) {
              score -= 0.6;
            }
          }
          // A vocal is not followed by a vocal.
          if (guard) {
            const outro = known(previous.outroVocalRisk);
            const intro = known(song.introVocalRisk);
            if (outro !== null && intro !== null) {
              if (outro >= VOCAL_RISK && intro >= VOCAL_RISK) {
                score -= 2.2;
                why.push('a vocal would follow a vocal');
              }
            } else if (previous.vocalRiskUnassessed === true || song.vocalRiskUnassessed === true) {
              score -= 0.2;
            }
          }
          // Familiar and unfamiliar take turns, so that the run stays awake.
          const beforeFamiliar = isFamiliar(previous, now);
          const thisFamiliar = isFamiliar(song, now);
          if (beforeFamiliar !== thisFamiliar) {
            score += beforeFamiliar ? 0.6 : 0.4;
            why.push(beforeFamiliar ? 'something new' : 'something familiar');
          }
          // Three songs of one genre in a row are dull.
          const before2 = chosen.length > 1 ? chosen[chosen.length - 2] : null;
          if (before2 && song.genre && previous.genre && before2.genre
              && song.genre === previous.genre && previous.genre === before2.genre) {
            score -= 1.5;
            why.push('the same genre three times');
          }
        }

        if (song.artist && previous && song.artist === previous.artist) {
          why.push('the same artist');
        } else if (song.artist) {
          why.push('a different artist');
        }

        if (score > bestScore) {
          best = song;
          bestScore = score;
          // The notes come first: a rule that was let go is the thing the
          // person needs to know about this place.
          bestReasons = reasons.concat(why);
        }
      }

      if (!best) {
        // The pool was emptied by something else; a song is taken from what
        // is left, so that no song is ever dropped.
        best = remaining[0];
        bestReasons = reasons.slice();
      }

      pick(best, bestScore, bestReasons);
    }

    return { order: order, steps: steps, shape: shape, seed: seed };
  }

  /**
   * What the plan did, in words.
   *
   * @param reasons the reasons of the step
   * @return one line
   */
  function describeStep(reasons) {
    if (!reasons || !reasons.length) return 'a free choice';
    const parts = [];
    for (const reason of reasons) {
      if (parts.indexOf(reason) >= 0) continue;
      parts.push(reason);
      if (parts.length >= 3) break;
    }
    return parts.join(', ');
  }

  /**
   * The song that should come after a given song.
   *
   * @param tracks the songs
   * @param current the song that is playing
   * @param opts the options
   * @return the song and the reason, or null when there is none
   */
  function nextTrack(tracks, current, opts) {
    const songs = dedupe(Array.isArray(tracks) ? tracks : []);
    if (!songs.length || !current) return null;
    const pool = songs.filter((song) => keyOf(song) !== keyOf(current));
    if (!pool.length) return null;
    const options = opts || {};
    const plan = buildPlan([current].concat(pool), Object.assign({}, options, { start: current }));
    const chosen = plan.order.find((song) => keyOf(song) !== keyOf(current));
    if (!chosen) return null;
    const step = plan.steps[plan.order.indexOf(chosen)] || {};
    return { track: chosen, reason: step.reason || 'a free choice', score: step.score || 0 };
  }

  /**
   * What the planner does, in a line the settings can show.
   *
   * @param opts the options
   * @return the line
   */
  function describe(opts) {
    opts = opts || {};
    const shape = opts.shape === 'rise' || opts.shape === 'steady' ? opts.shape : 'wave';
    const gap = typeof opts.artistGap === 'number' && opts.artistGap >= 1
      ? String(Math.round(opts.artistGap))
      : 'a fifth of the run';
    return 'The artists are kept apart (' + gap + '), the songs that have not been heard come first, '
      + 'the energy rises and falls in a \'' + shape + '\', and the key and the tempo fit where they were measured.';
  }

  window.MixMindFlowShuffle = {
    version: VERSION,
    buildPlan: buildPlan,
    nextTrack: nextTrack,
    describe: describe,
  };
})();
