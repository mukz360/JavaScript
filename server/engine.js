// Mixing engine: Camelot keys, tempo curve, candidate filtering and scoring.
// Pure functions only, so it can be unit tested without the server.

const MINOR = { 'G#': 1, 'AB': 1, 'D#': 2, 'EB': 2, 'A#': 3, 'BB': 3, 'F': 4, 'C': 5, 'G': 6, 'D': 7, 'A': 8, 'E': 9, 'B': 10, 'F#': 11, 'GB': 11, 'C#': 12, 'DB': 12 };
const MAJOR = { 'B': 1, 'CB': 1, 'F#': 2, 'GB': 2, 'C#': 3, 'DB': 3, 'G#': 4, 'AB': 4, 'D#': 5, 'EB': 5, 'A#': 6, 'BB': 6, 'F': 7, 'C': 8, 'G': 9, 'D': 10, 'A': 11, 'E': 12 };

/**
 * Parse a key in Camelot (8A), Open Key (1m / 1d) or musical notation (Am, F#m, Ab, C major).
 * Returns { num: 1-12, letter: 'A' | 'B' } or null.
 */
export function parseKey(raw) {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).trim().toUpperCase().replace(/♯/g, '#').replace(/♭/g, 'B').replace(/\s+/g, '');
  if (!s) return null;
  let m = s.match(/^0?(\d{1,2})([AB])$/);
  if (m) {
    const num = Number(m[1]);
    return num >= 1 && num <= 12 ? { num, letter: m[2] } : null;
  }
  m = s.match(/^0?(\d{1,2})([MD])$/); // Open Key: 1m = 8A, 1d = 8B
  if (m) {
    const n = Number(m[1]);
    if (n < 1 || n > 12) return null;
    return { num: ((n + 6) % 12) + 1, letter: m[2] === 'M' ? 'A' : 'B' };
  }
  m = s.match(/^([A-G])([#B]?)(MINOR|MIN|M|MAJOR|MAJ)?$/);
  if (m) {
    const note = m[1] + (m[2] || '');
    const minor = m[3] === 'M' || m[3] === 'MIN' || m[3] === 'MINOR';
    const num = (minor ? MINOR : MAJOR)[note];
    return num ? { num, letter: minor ? 'A' : 'B' } : null;
  }
  return null;
}

export function keyLabel(k) {
  return k ? `${k.num}${k.letter}` : '?';
}

/** Shift a Camelot key by a number of semitones (up one semitone = +7 on the wheel). */
export function shiftKey(k, semitones) {
  if (!k || !semitones) return k;
  const num = ((((k.num - 1) + 7 * semitones) % 12) + 12) % 12 + 1;
  return { num, letter: k.letter };
}

/** Semitones a track moves when pitched from origBpm to playBpm without key lock. */
export function semitonesForPitch(origBpm, playBpm) {
  return 12 * Math.log2(playBpm / origBpm);
}

/** Compatibility of moving from key a to key b. */
export function keyFit(a, b) {
  if (!a || !b) return { score: 0.5, move: 'unknown key' };
  const d = ((b.num - a.num) % 12 + 12) % 12; // 0..11 steps clockwise
  if (a.letter === b.letter) {
    if (d === 0) return { score: 1, move: 'same key' };
    if (d === 1) return { score: 0.9, move: '+1' };
    if (d === 11) return { score: 0.9, move: '-1' };
    if (d === 2) return { score: 0.55, move: '+2 energy boost' };
    if (d === 10) return { score: 0.3, move: '-2' };
    return { score: 0, move: 'clash' };
  }
  if (d === 0) return { score: 0.85, move: a.letter === 'A' ? 'relative major' : 'relative minor' };
  if (d === 1 || d === 11) return { score: 0.4, move: 'diagonal' };
  return { score: 0, move: 'clash' };
}

/** Typical tempo bands per genre (consensus from DJ BPM guides; Groove House is an estimate). */
export const GENRE_BANDS = {
  House: [120, 130], 'Deep House': [118, 125], 'Tech House': [122, 130], Techno: [125, 145],
  DnB: [168, 178], Latino: [90, 110], 'Groove House': [120, 126], Disco: [110, 130],
};

/** Keep the curve's target inside the active genre's band. */
export function genreTarget(target, genre) {
  const b = GENRE_BANDS[genre];
  if (!b || !target) return target;
  return Math.min(b[1], Math.max(b[0], target));
}

/** Default tempo curve for a set, as fractions of set length. */
export function defaultCurve({ startBpm = 112, peakBpm = 126, endBpm = 124 } = {}) {
  const build = startBpm + (peakBpm - startBpm) * 0.4;
  return [[0, startBpm], [0.25, build], [0.5, startBpm + (peakBpm - startBpm) * 0.72], [0.67, peakBpm], [0.93, peakBpm], [1, endBpm]];
}

/** Target BPM at a fraction (0..1) through the set. */
export function targetBpm(curve, frac) {
  const f = Math.min(1, Math.max(0, frac));
  for (let i = 1; i < curve.length; i++) {
    if (f <= curve[i][0]) {
      const [x0, y0] = curve[i - 1];
      const [x1, y1] = curve[i];
      return y0 + (y1 - y0) * ((f - x0) / (x1 - x0 || 1));
    }
  }
  return curve[curve.length - 1][1];
}

/** The tempo variant (native, double or half time) of a track closest to a reference BPM. */
export function bestVariant(bpm, ref) {
  if (!bpm || !ref) return bpm || null;
  return [bpm, bpm * 2, bpm / 2].reduce((best, v) => (Math.abs(v - ref) < Math.abs(best - ref) ? v : best));
}

/**
 * Can `cand` be mixed after `current`? Returns details used by both the filter and the scorer.
 * opts: { maxPitch: 0.06, keyLock: true }
 */
export function transition(current, cand, opts = {}) {
  const maxPitch = opts.maxPitch ?? 0.06;
  const keyLock = opts.keyLock ?? true;
  const curBpm = current?.playBpm || current?.bpm || null;
  const candKey = parseKey(cand.key);
  const curKey = current ? parseKey(current.playKey || current.key) : null;
  if (!curBpm || !cand.bpm) {
    const fit = current ? keyFit(curKey, candKey) : { score: 1, move: 'opener' };
    // Without a BPM on the candidate we cannot promise a clean blend: needs the DJ's ears
    const ok = !cand.bpm ? false : fit.score > 0;
    return { ok, okTempo: !!cand.bpm, pitch: 0, playBpm: cand.bpm || curBpm || null, effKey: candKey, fit, unknownTempo: !cand.bpm };
  }
  const variant = bestVariant(cand.bpm, curBpm);
  const pitch = curBpm / variant - 1;
  const okTempo = Math.abs(pitch) <= maxPitch + 1e-9;
  let effKey = candKey;
  if (!keyLock && candKey) effKey = shiftKey(candKey, Math.round(semitonesForPitch(variant, curBpm)));
  const fit = current ? keyFit(curKey, effKey) : { score: 1, move: 'opener' };
  return { ok: okTempo && fit.score > 0, okTempo, pitch, variant, playBpm: curBpm, effKey, fit };
}

/**
 * Score and rank candidates.
 * ctx: { current, target, votes: Map(trackId -> decayed votes), weights, opts, played: Set, recentArtists: [] }
 */
export function rank(cands, ctx) {
  const w = { votes: 0.5, key: 0.25, tempo: 0.2, fresh: 0.05, ...(ctx.weights || {}) };
  const sigma = ctx.opts?.tempoSigma ?? 3;
  const maxVotes = Math.max(1, ...cands.map((c) => ctx.votes.get(c.id) || 0));
  const out = [];
  for (const c of cands) {
    if (ctx.played?.has(c.id)) continue;
    if (ctx.current && c.id === ctx.current.id) continue;
    const t = transition(ctx.current, c, ctx.opts);
    // Changing genre (e.g. house to DnB) can't be blended by pitching: allow it, flag a cut
    if (ctx.genreJump && c.bpm && !t.okTempo && t.fit.score >= 0) {
      t.ok = true;
      t.jump = true;
    }
    const v = (ctx.votes.get(c.id) || 0) / maxVotes;
    const variant = c.bpm ? bestVariant(c.bpm, ctx.target) : null;
    // Keep the night in order: tracks well ahead of (or behind) the curve wait their turn
    let pace = null;
    if (variant && ctx.target && !t.jump) {
      // Measure against the curve, but never punish staying near what is already playing
      // (if the floor is already faster than the curve, holding that tempo is fine)
      const cur = ctx.current ? ctx.current.playBpm || ctx.current.bpm : null;
      const hi = cur ? Math.max(ctx.target, cur) : ctx.target;
      const lo = cur ? Math.min(ctx.target, cur) : ctx.target;
      if (variant - hi > (ctx.opts?.maxAhead ?? 5)) pace = 'too fast for now';
      else if (lo - variant > (ctx.opts?.maxBehind ?? 8)) pace = 'too slow for now';
      if (pace) t.ok = false;
    }
    const tempo = variant && ctx.target ? Math.exp(-(((variant - ctx.target) / sigma) ** 2)) : 0.5;
    let key = t.fit.score;
    if (c.estimated) key *= 0.75;
    const artistRepeat = (ctx.recentArtists || []).some((a) => a && c.artist && a.toLowerCase() === c.artist.toLowerCase());
    const fresh = artistRepeat ? 0 : 1;
    const score = w.votes * v + w.key * key + w.tempo * tempo + w.fresh * fresh;
    out.push({
      track: c,
      score,
      mixable: t.ok,
      votes: ctx.votes.get(c.id) || 0,
      pitch: t.pitch,
      playBpm: t.playBpm,
      move: t.fit.move,
      effKey: keyLabel(t.effKey),
      needsConfirm: !!c.estimated || !c.bpm || !c.key,
      pace,
      reasons: [t.jump ? 'genre change: plan a cut or echo out' : '', pace || '', reasonText(c, t, ctx.target)].filter(Boolean).join(' · '),
    });
  }
  out.sort((a, b) => (b.mixable - a.mixable) || (b.score - a.score));
  return out;
}

function reasonText(c, t, target) {
  const parts = [];
  if (t.fit) parts.push(`${t.fit.move}`);
  if (t.pitch !== undefined && t.variant) {
    const pct = (t.pitch * 100).toFixed(1);
    parts.push(`${t.pitch >= 0 ? '+' : ''}${pct}% pitch`);
    if (t.variant !== c.bpm) parts.push(t.variant > c.bpm ? 'double time' : 'half time');
  }
  if (target && c.bpm) {
    const d = bestVariant(c.bpm, target) - target;
    parts.push(`${d >= 0 ? '+' : ''}${d.toFixed(1)} BPM vs target`);
  }
  if (!c.bpm) parts.push('BPM unknown');
  if (c.estimated) parts.push('BPM/key estimated');
  return parts.join(' · ');
}

/**
 * Find one track that links current -> bridge -> goal, all within limits.
 * Returns the best bridge track or null.
 */
export function findBridge(current, goal, pool, opts = {}) {
  let best = null;
  for (const b of pool) {
    if (b.id === goal.id || (current && b.id === current.id)) continue;
    const t1 = transition(current, b, opts);
    if (!t1.ok) continue;
    const asCurrent = { ...b, playBpm: t1.playBpm, playKey: keyLabel(t1.effKey) };
    const t2 = transition(asCurrent, goal, opts);
    if (!t2.ok) continue;
    const s = t1.fit.score + t2.fit.score - Math.abs(t1.pitch) - Math.abs(t2.pitch);
    if (!best || s > best.s) best = { s, track: b };
  }
  return best ? best.track : null;
}

/** Keys that mix from `raw` (Camelot), best first: same, ±1, relative, then +2 boost. */
export function safeKeys(raw) {
  const k = parseKey(raw);
  if (!k) return [];
  const wrap = (n) => ((n - 1 + 12) % 12) + 1;
  const other = k.letter === 'A' ? 'B' : 'A';
  return [
    { key: `${k.num}${k.letter}`, move: 'same key' },
    { key: `${wrap(k.num + 1)}${k.letter}`, move: '+1' },
    { key: `${wrap(k.num - 1)}${k.letter}`, move: '-1' },
    { key: `${k.num}${other}`, move: k.letter === 'A' ? 'relative major' : 'relative minor' },
    { key: `${wrap(k.num + 2)}${k.letter}`, move: '+2 energy boost' },
  ];
}

/**
 * How well `cand` mixes out of `current`, as a 0-100 score and a short hint for the decks.
 * Key fit counts 60, tempo 40 (no pitch change = 40, at the pitch limit = 0).
 */
export function mixHint(current, cand, opts = {}) {
  const maxPitch = opts.maxPitch ?? 0.06;
  const t = transition(current, cand, opts);
  if (!current) return { score: null, ok: t.ok, hint: 'Nothing playing yet', key: keyLabel(t.effKey), pitch: null, bpmGap: null };
  const keyPts = 60 * t.fit.score;
  let tempoPts = 20; // unknown tempo: neither good nor bad
  if (t.variant) tempoPts = t.okTempo ? 40 * (1 - Math.min(1, Math.abs(t.pitch) / Math.max(maxPitch, 0.001))) : 0;
  const curBpm = current.playBpm || current.bpm || null;
  const bpmGap = curBpm && t.variant ? Math.round((t.variant - curBpm) * 10) / 10 : null;
  const bits = [];
  bits.push(t.fit.move === 'unknown key' ? 'key unknown' : `${t.fit.move} (${keyLabel(parseKey(current.playKey || current.key))} → ${keyLabel(t.effKey)})`);
  if (t.unknownTempo) bits.push('BPM unknown, check by ear');
  else if (t.okTempo) bits.push(Math.abs(t.pitch) < 0.0005 ? 'no pitch change' : `${t.pitch >= 0 ? '+' : ''}${(t.pitch * 100).toFixed(1)}% pitch`);
  else bits.push(`${bpmGap > 0 ? '+' : ''}${bpmGap} BPM, too far to pitch`);
  if (t.variant && cand.bpm && t.variant !== cand.bpm) bits.push(t.variant > cand.bpm ? 'double time' : 'half time');
  return { score: Math.round(keyPts + tempoPts), ok: t.ok, hint: bits.join(' · '), key: keyLabel(t.effKey), pitch: t.pitch ?? null, bpmGap };
}
