// Central state: settings, library, votes, genre vote, chat and the running set.
// Persisted to data/state.json so a restart mid-party loses nothing.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { rank, findBridge, transition, targetBpm, defaultCurve, keyLabel, parseKey, genreTarget, mixHint, safeKeys } from './engine.js';
import { trackGenres, guessGenre, enrichFromRekordbox, matchKey, norm } from './library.js';

export const ALL_GENRES = ['House', 'Deep House', 'Tech House', 'Techno', 'DnB', 'Latino', 'Groove House', 'Disco'];

export function defaultSettings() {
  return {
    pin: String(crypto.randomInt(1000, 10000)),
    bridgeToken: crypto.randomBytes(12).toString('hex'),
    publicUrl: '',
    wifi: { ssid: '', password: '', type: 'WPA' },
    sources: { playlists: true, genres: true, openSpotify: false },
    combine: 'either',
    followGenre: true,
    freeze: false,
    genreShortlist: [...ALL_GENRES],
    enabledGenres: [...ALL_GENRES],
    genreRule: { leadPts: 10, holdMin: 2, gapMin: 10, resetOnSwitch: true, minVotes: 2 },
    voting: { maxTokens: 2, regenMin: 5, halfLifeMin: 15 },
    curve: { lengthMin: 180, startBpm: 112, peakBpm: 126, endBpm: 124 },
    mixing: { maxPitchPct: 6, keyLock: true, tempoSigma: 3, maxAheadBpm: 5, maxBehindBpm: 8 },
    weights: { votes: 0.5, key: 0.25, tempo: 0.2, fresh: 0.05 },
    chat: { enabled: true, delaySec: 2, banned: [] },
    // Guests line up songs for genres that are not playing yet; they join the votes when that genre goes live
    suggestions: { enabled: true, perGuestPerGenre: 5 },
    spotifyClientId: '',
    getSongBpmKey: '',
    partyName: 'Friday at yours',
    decks: { followDecks: true, oscEnabled: true, oscPort: 4460 },
    // Music-reactive visuals on the TV: mode off | background | full, style kaleido | tunnel | liquid
    visuals: { mode: 'off', style: 'kaleido', intensity: 0.7 },
    // Fair play: new Spotify requests per guest per night, and how long an artist rests after being played
    fairPlay: { requestCap: 3, artistCooldownMin: 30 },
    // Emoji taps from phones float across the TV and feed the energy meter
    reactions: { enabled: true, emojis: ['🔥', '🙌', '❤️', '💃', '🤯'], perMin: 20 },
    // DDJ-FLX4 over MIDI: LOAD puts the next pick on that deck, the faders tell which deck is live
    midi: { enabled: true, holdSec: 2 },
    // End of night recap: shown on phones and the TV once you switch it on
    recap: { showGuests: false },
  };
}

function emptyData() {
  return {
    settings: defaultSettings(),
    library: { tracks: [], playlists: [], importedAt: null },
    session: { startedAt: null, nowPlaying: null, upNext: null, history: [], activeGenre: null, lastSwitchAt: null, leader: null, leaderSince: null, decks: {}, liveDeck: null },
    votes: [],
    genreVotes: {},
    // { [genre]: { [trackId]: { by: [deviceId], t } } }: songs lined up for a genre before it plays
    genreQueues: {},
    chat: [],
    devices: {},
    // DJ vetoes: { [trackId]: time }. Vetoed songs cannot be voted, requested or lined up tonight
    vetoed: {},
    // Recent emoji taps for the energy meter: [{ t, e, d }]
    reacts: [],
    // Running totals for the end of night recap (votes are removed once a song plays, these are not)
    stats: { votes: {}, guests: {}, emojis: {}, energy: {}, peak: null },
    recapPlaylist: null,
  };
}

const REACT_KEEP_MS = 10 * 60000;
const REACT_GAP_MS = 250;

/** Artist names in a credit like "A, B feat. C" or "A & B", lower case. */
export function artistSet(artist) {
  return new Set(String(artist || '').toLowerCase().split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bvs\.?|\bx\b|\band\b)\s*/).map((a) => a.trim()).filter(Boolean));
}

function deepMerge(base, patch) {
  if (Array.isArray(patch) || typeof patch !== 'object' || patch === null) return patch;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' ? deepMerge(base[k], v) : v;
  }
  return out;
}

const NAME_MAX = 20;
const CHAT_MAX = 200;
const CHAT_KEEP = 300;
const CHAT_GAP_MS = 3000;

export class Store {
  constructor(file) {
    this.file = file;
    this.listeners = new Set();
    this.d = emptyData();
    this.trackById = new Map();
    if (file && fs.existsSync(file)) {
      try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        this.d = deepMerge(emptyData(), saved);
        this.d.settings = deepMerge(defaultSettings(), saved.settings || {});
        if (saved.settings?.pin) this.d.settings.pin = saved.settings.pin;
        if (saved.settings?.bridgeToken) this.d.settings.bridgeToken = saved.settings.bridgeToken;
      } catch (e) {
        console.error('Could not read saved state, starting fresh:', e.message);
      }
    }
    this.reindex();
    this.saveTimer = null;
    this.save();
  }

  // ---------- persistence and change events ----------
  reindex() {
    this.trackById = new Map(this.d.library.tracks.map((t) => [t.id, t]));
  }

  save() {
    if (!this.file) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.d));
      fs.renameSync(tmp, this.file);
    }, 500);
  }

  changed() {
    this.save();
    for (const fn of this.listeners) fn();
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get settings() {
    return this.d.settings;
  }

  // ---------- devices and vote tokens ----------
  device(id) {
    const s = this.settings.voting;
    let dev = this.d.devices[id];
    if (!dev) dev = this.d.devices[id] = { name: '', tokens: s.maxTokens, lastRegen: Date.now(), muted: false, lastChat: 0 };
    const regenMs = s.regenMin * 60000;
    const now = Date.now();
    if (dev.tokens >= s.maxTokens) {
      dev.tokens = s.maxTokens;
      dev.lastRegen = now;
    } else {
      const n = Math.floor((now - dev.lastRegen) / regenMs);
      if (n > 0) {
        dev.tokens = Math.min(s.maxTokens, dev.tokens + n);
        dev.lastRegen += n * regenMs;
        if (dev.tokens >= s.maxTokens) dev.lastRegen = now;
      }
    }
    return dev;
  }

  guestStat(deviceId) {
    return (this.d.stats.guests[deviceId] ||= { votes: 0, requests: 0, lineups: 0, reactions: 0 });
  }

  setName(deviceId, name) {
    const clean = String(name || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, NAME_MAX);
    this.device(deviceId).name = clean;
    this.changed();
    return { ok: true, name: clean };
  }

  // ---------- library ----------
  importRekordbox({ tracks, playlists }) {
    const keep = this.d.library.tracks.filter((t) => t.source !== 'rekordbox');
    const oldPl = new Map(this.d.library.playlists.map((p) => [p.id, p]));
    const rbPl = playlists.map((p) => this.mergePlaylist(p, oldPl.get(p.id)));
    const otherPl = this.d.library.playlists.filter((p) => p.source !== 'rekordbox');
    this.d.library.tracks = [...tracks, ...keep];
    this.d.library.playlists = [...rbPl, ...otherPl];
    enrichFromRekordbox(keep.filter((t) => t.source === 'spotify'), tracks);
    this.d.library.importedAt = Date.now();
    this.reindex();
    this.changed();
    return { tracks: tracks.length, playlists: playlists.length };
  }

  importSpotify({ tracks, playlists }) {
    const rb = this.d.library.tracks.filter((t) => t.source === 'rekordbox');
    const requested = this.d.library.tracks.filter((t) => t.source === 'spotify' && (t.requested || t.suggested));
    const existing = new Map(this.d.library.tracks.filter((t) => t.source === 'spotify').map((t) => [t.id, t]));
    const merged = tracks.map((t) => {
      const old = existing.get(t.id);
      // Keep manual edits and earlier lookups
      return old && (old.bpmSource === 'manual' || old.bpmSource === 'getsongbpm') ? { ...t, bpm: old.bpm, key: old.key, estimated: old.estimated, bpmSource: old.bpmSource } : t;
    });
    const ids = new Set(merged.map((t) => t.id));
    enrichFromRekordbox(merged, rb);
    const oldPl = new Map(this.d.library.playlists.map((p) => [p.id, p]));
    const spPl = playlists.map((p) => this.mergePlaylist(p, oldPl.get(p.id)));
    this.d.library.tracks = [...rb, ...merged, ...requested.filter((t) => !ids.has(t.id))];
    this.d.library.playlists = [...this.d.library.playlists.filter((p) => p.source !== 'spotify'), ...spPl];
    this.reindex();
    this.changed();
    return { tracks: merged.length, playlists: playlists.length };
  }

  mergePlaylist(p, old) {
    return {
      ...p,
      votable: old ? old.votable : false,
      genre: old ? old.genre : guessGenre(p.name, this.settings.genreShortlist),
    };
  }

  addRequestedTrack(t) {
    if (this.trackById.has(t.id)) {
      const have = this.trackById.get(t.id);
      if (have.suggested) have.requested = true;
      return have;
    }
    const track = { ...t, requested: true };
    enrichFromRekordbox([track], this.d.library.tracks.filter((x) => x.source === 'rekordbox'));
    this.d.library.tracks.push(track);
    this.trackById.set(track.id, track);
    return track;
  }

  /** A Spotify search result someone lined up for a genre. Not open for votes until that genre plays. */
  addSuggestedTrack(t) {
    if (this.trackById.has(t.id)) return this.trackById.get(t.id);
    const track = { ...t, suggested: true };
    enrichFromRekordbox([track], this.d.library.tracks.filter((x) => x.source === 'rekordbox'));
    this.d.library.tracks.push(track);
    this.trackById.set(track.id, track);
    return track;
  }

  editTrack(id, { bpm, key }) {
    const t = this.trackById.get(id);
    if (!t) return { ok: false, error: 'Unknown track' };
    if (bpm !== undefined) t.bpm = bpm ? Number(bpm) : null;
    if (key !== undefined) {
      const k = parseKey(key);
      t.key = k ? keyLabel(k) : null;
    }
    t.estimated = false;
    t.bpmSource = 'manual';
    this.changed();
    return { ok: true };
  }

  setPlaylist(id, patch) {
    const p = this.d.library.playlists.find((x) => x.id === id);
    if (!p) return { ok: false, error: 'Unknown playlist' };
    if ('votable' in patch) p.votable = !!patch.votable;
    if ('genre' in patch) p.genre = patch.genre || null;
    this.changed();
    return { ok: true };
  }

  // ---------- pool ----------
  genresOf(track) {
    const out = trackGenres(track, this.d.library.playlists, this.settings.genreShortlist);
    for (const [g, q] of Object.entries(this.d.genreQueues)) if (q[track.id] && !out.includes(g)) out.push(g);
    return out;
  }

  inPool(track) {
    const s = this.settings;
    if (track.source === 'deck') return false;
    if (this.d.vetoed[track.id]) return false;
    // Songs the crowd lined up for the genre that is playing now are always open
    const active = this.d.session.activeGenre;
    if (active && this.d.genreQueues[active]?.[track.id]) return true;
    if (track.requested) return !!s.sources.openSpotify;
    if (track.suggested) return false;
    const enabled = new Set(s.enabledGenres);
    const genres = this.genresOf(track);
    const inPl = s.sources.playlists ? this.d.library.playlists.some((p) => p.votable && p.trackIds.includes(track.id)) : null;
    const inGn = s.sources.genres ? genres.some((g) => enabled.has(g)) : null;
    let ok;
    if (inPl === null && inGn === null) ok = false;
    else if (inPl === null) ok = inGn;
    else if (inGn === null) ok = inPl;
    else if (s.combine === 'playlists') ok = inPl;
    else if (s.combine === 'genres') ok = inGn;
    else if (s.combine === 'both') ok = inPl && inGn;
    else ok = inPl || inGn;
    if (ok && s.followGenre && this.d.session.activeGenre) ok = genres.includes(this.d.session.activeGenre);
    return ok;
  }

  pool() {
    return this.d.library.tracks.filter((t) => this.inPool(t));
  }

  searchPool(q, limit = 40) {
    const n = String(q || '').toLowerCase().trim();
    const played = new Set(this.d.session.history.map((h) => h.trackId));
    const res = [];
    for (const t of this.pool()) {
      if (played.has(t.id)) continue;
      if (n && !(`${t.title} ${t.artist}`.toLowerCase().includes(n))) continue;
      res.push(t);
      if (res.length >= limit) break;
    }
    return res;
  }

  // ---------- votes ----------
  decayedVotes() {
    const half = this.settings.voting.halfLifeMin * 60000;
    const now = Date.now();
    const m = new Map();
    for (const v of this.d.votes) m.set(v.trackId, (m.get(v.trackId) || 0) + 0.5 ** ((now - v.t) / half));
    return m;
  }

  rawVotes() {
    const m = new Map();
    for (const v of this.d.votes) m.set(v.trackId, (m.get(v.trackId) || 0) + 1);
    return m;
  }

  vote(deviceId, trackId) {
    if (this.settings.freeze) return { ok: false, error: 'Track voting is paused by the DJ' };
    const track = this.trackById.get(trackId);
    if (this.d.vetoed[trackId]) return { ok: false, error: 'The DJ is passing on that one tonight' };
    if (!track || !this.inPool(track)) return { ok: false, error: 'That track is not open for votes right now' };
    if (this.d.session.history.some((h) => h.trackId === trackId)) return { ok: false, error: 'Already played tonight' };
    if (this.d.votes.some((v) => v.trackId === trackId && v.deviceId === deviceId)) return { ok: false, error: 'You already voted for this one' };
    const rest = this.artistCooldown(track);
    if (rest) return { ok: false, error: `${track.artist} just played, back in ${rest} min` };
    const dev = this.device(deviceId);
    if (dev.tokens <= 0) return { ok: false, error: 'No votes left, more soon' };
    if (dev.tokens === this.settings.voting.maxTokens) dev.lastRegen = Date.now();
    dev.tokens -= 1;
    this.d.votes.push({ trackId, deviceId, t: Date.now() });
    this.d.stats.votes[trackId] = (this.d.stats.votes[trackId] || 0) + 1;
    this.guestStat(deviceId).votes += 1;
    this.changed();
    return { ok: true };
  }

  // ---------- fair play ----------
  /** Minutes until an artist who played recently is open again (0 = open now). */
  artistCooldown(track) {
    const mins = this.settings.fairPlay.artistCooldownMin;
    if (!mins || !track?.artist) return 0;
    const want = artistSet(track.artist);
    const cut = Date.now() - mins * 60000;
    for (let i = this.d.session.history.length - 1; i >= 0; i--) {
      const h = this.d.session.history[i];
      if (h.t < cut) break;
      if (h.trackId === track.id) continue;
      const t = this.trackById.get(h.trackId);
      if (!t) continue;
      for (const a of artistSet(t.artist)) {
        if (want.has(a)) return Math.max(1, Math.ceil((h.t + mins * 60000 - Date.now()) / 60000));
      }
    }
    return 0;
  }

  /** New songs this guest may still request from Spotify tonight (Infinity when there is no cap). */
  requestsLeft(deviceId) {
    const cap = Number(this.settings.fairPlay.requestCap) || 0;
    if (!cap) return Infinity;
    return Math.max(0, cap - (this.d.stats.guests[deviceId]?.requests || 0));
  }

  noteRequest(deviceId) {
    this.guestStat(deviceId).requests += 1;
  }

  /** DJ says no: votes come off (tokens back to the guests who spent them) and the song is closed for the night. */
  veto(trackId) {
    if (!this.trackById.has(trackId)) return { ok: false, error: 'Unknown track' };
    const max = this.settings.voting.maxTokens;
    let refunded = 0;
    for (const v of this.d.votes) {
      if (v.trackId !== trackId || v.queued) continue;
      const dev = this.device(v.deviceId);
      dev.tokens = Math.min(max, dev.tokens + 1);
      refunded += 1;
    }
    this.d.votes = this.d.votes.filter((v) => v.trackId !== trackId);
    for (const q of Object.values(this.d.genreQueues)) delete q[trackId];
    if (this.d.session.upNext === trackId) this.d.session.upNext = null;
    this.d.vetoed[trackId] = Date.now();
    this.changed();
    return { ok: true, refunded };
  }

  unveto(trackId) {
    delete this.d.vetoed[trackId];
    this.changed();
    return { ok: true };
  }

  vetoList() {
    return Object.entries(this.d.vetoed).sort((a, b) => b[1] - a[1]).map(([id, t]) => ({ t, track: pub(this.trackById.get(id)) })).filter((x) => x.track);
  }

  // ---------- reactions and the energy meter ----------
  react(deviceId, emoji) {
    const r = this.settings.reactions;
    if (!r.enabled) return { ok: false, error: 'Reactions are off' };
    if (!r.emojis.includes(emoji)) return { ok: false, error: 'Unknown reaction' };
    const dev = this.device(deviceId);
    if (dev.muted) return { ok: true, silent: true };
    const now = Date.now();
    dev.reactTimes = (dev.reactTimes || []).filter((t) => now - t < 60000);
    if (dev.reactTimes.length && now - dev.reactTimes[dev.reactTimes.length - 1] < REACT_GAP_MS) return { ok: false, error: 'Easy, one at a time' };
    if (dev.reactTimes.length >= r.perMin) return { ok: false, error: 'Save some for the drop' };
    dev.reactTimes.push(now);
    this.d.reacts.push({ t: now, e: emoji, d: deviceId });
    while (this.d.reacts.length && now - this.d.reacts[0].t > REACT_KEEP_MS) this.d.reacts.shift();
    this.d.stats.emojis[emoji] = (this.d.stats.emojis[emoji] || 0) + 1;
    this.guestStat(deviceId).reactions += 1;
    this.save(); // no full broadcast per tap; the energy meter refreshes on the 5 second tick
    return { ok: true, emoji };
  }

  /**
   * Crowd energy 0-100 from emoji taps: taps per minute per phone over the last minute,
   * squashed so a handful of keen guests can't max it out alone. Trend compares with the two minutes before.
   */
  energy(audience = 0) {
    const now = Date.now();
    const last = this.d.reacts.filter((x) => now - x.t < 60000);
    const before = this.d.reacts.filter((x) => now - x.t >= 60000 && now - x.t < 180000);
    const heads = Math.max(3, audience, new Set(last.map((x) => x.d)).size);
    const perHead = last.length / heads;
    const score = Math.round(100 * (1 - Math.exp(-perHead / 1.5)));
    const prevRate = before.length / 2;
    const trend = last.length > prevRate * 1.3 + 1 ? 'up' : last.length < prevRate * 0.7 - 1 ? 'down' : 'steady';
    const counts = {};
    for (const x of last) counts[x.e] = (counts[x.e] || 0) + 1;
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    return { score, perMin: last.length, people: new Set(last.map((x) => x.d)).size, trend, top };
  }

  /** Called every few seconds: keeps per-track energy and the night's peak for the recap. */
  sampleEnergy(audience = 0) {
    const e = this.energy(audience);
    const np = this.d.session.nowPlaying?.trackId;
    if (np) {
      const s = (this.d.stats.energy[np] ||= { sum: 0, n: 0, max: 0 });
      s.sum += e.score;
      s.n += 1;
      s.max = Math.max(s.max, e.score);
    }
    if (e.score > 0 && (!this.d.stats.peak || e.score > this.d.stats.peak.score)) this.d.stats.peak = { score: e.score, t: Date.now(), trackId: np || null, top: e.top };
    return e;
  }

  // ---------- end of night recap ----------
  recap() {
    const st = this.d.stats;
    const s = this.d.session;
    const played = s.history.map((h, i) => {
      const t = this.trackById.get(h.trackId);
      const en = st.energy[h.trackId];
      return { n: i + 1, t: h.t, track: pub(t), votes: st.votes[h.trackId] || 0, energy: en && en.n ? Math.round(en.sum / en.n) : null };
    }).filter((x) => x.track);
    const topVoted = Object.entries(st.votes).sort((a, b) => b[1] - a[1]).slice(0, 10)
      .map(([id, n]) => ({ track: pub(this.trackById.get(id)), votes: n, played: s.history.some((h) => h.trackId === id) })).filter((x) => x.track);
    const guests = Object.entries(st.guests).map(([id, g]) => ({ name: this.d.devices[id]?.name || '', ...g, score: g.votes + 2 * g.requests + g.lineups }))
      .filter((g) => g.score > 0).sort((a, b) => b.score - a.score);
    const topGuests = guests.filter((g) => g.name).slice(0, 5).map(({ name, votes, requests, lineups, reactions }) => ({ name, votes, requests, lineups, reactions }));
    const peakT = st.peak?.trackId ? this.trackById.get(st.peak.trackId) : null;
    const emojis = Object.entries(st.emojis).sort((a, b) => b[1] - a[1]).map(([e, n]) => ({ e, n }));
    const first = s.history[0]?.t || s.startedAt || null;
    const lastT = s.history.length ? s.history[s.history.length - 1].t : null;
    return {
      partyName: this.settings.partyName,
      date: first,
      hours: first && lastT ? Math.round(((Date.now() - first) / 3600000) * 10) / 10 : null,
      played,
      topVoted,
      topGuests,
      guestsTakingPart: guests.length,
      totalVotes: Object.values(st.votes).reduce((a, b) => a + b, 0),
      emojis,
      totalReactions: emojis.reduce((a, b) => a + b.n, 0),
      peak: st.peak && peakT ? { score: st.peak.score, t: st.peak.t, track: pub(peakT), top: st.peak.top } : null,
      playlist: this.d.recapPlaylist,
    };
  }

  // ---------- harmonic and BPM hints for the top crowd picks ----------
  /** The crowd's top voted songs, re-ranked by how well each mixes out of what is playing now. */
  hints(limit = 8) {
    const cur = this.current();
    const raw = this.rawVotes();
    const decayed = this.decayedVotes();
    const played = new Set(this.d.session.history.map((h) => h.trackId));
    const top = [...raw.keys()].filter((id) => !played.has(id) && this.trackById.has(id) && id !== cur?.id)
      .sort((a, b) => (decayed.get(b) || 0) - (decayed.get(a) || 0)).slice(0, limit);
    const rows = top.map((id) => {
      const t = this.trackById.get(id);
      const h = mixHint(cur, t, this.mixOpts());
      const rest = this.artistCooldown(t);
      return { track: pub(t), votes: raw.get(id), score: h.score, ok: h.ok && !rest, hint: rest ? `artist rests ${rest} more min · ${h.hint}` : h.hint, playKey: h.key, pitch: h.pitch, bpmGap: h.bpmGap, cooldown: rest };
    });
    rows.sort((a, b) => (b.ok - a.ok) || ((b.score ?? 0) - (a.score ?? 0)) || b.votes - a.votes);
    const key = cur ? cur.playKey || cur.key : null;
    return { from: cur ? { track: pub(cur), bpm: cur.playBpm || cur.bpm || null, key } : null, safeKeys: safeKeys(key), rows };
  }

  genreVote(deviceId, genre) {
    if (genre && !this.settings.enabledGenres.includes(genre)) return { ok: false, error: 'Not in tonight\'s genre list' };
    if (genre) this.d.genreVotes[deviceId] = genre;
    else delete this.d.genreVotes[deviceId];
    this.updateLeader();
    this.changed();
    return { ok: true };
  }

  genreTally() {
    const counts = Object.fromEntries(this.settings.enabledGenres.map((g) => [g, 0]));
    let total = 0;
    for (const g of Object.values(this.d.genreVotes)) {
      if (g in counts) {
        counts[g] += 1;
        total += 1;
      }
    }
    const rows = Object.entries(counts).map(([genre, n]) => ({ genre, n, pct: total ? Math.round((100 * n) / total) : 0 })).sort((a, b) => b.n - a.n);
    return { rows, total };
  }

  updateLeader() {
    const { rows, total } = this.genreTally();
    const leader = total && rows[0].n > (rows[1]?.n || 0) ? rows[0].genre : null;
    if (leader !== this.d.session.leader) {
      this.d.session.leader = leader;
      this.d.session.leaderSince = leader ? Date.now() : null;
    }
  }

  genreStatus() {
    const r = this.settings.genreRule;
    const s = this.d.session;
    const { rows, total } = this.genreTally();
    const now = Date.now();
    const lead = rows.length ? rows[0].pct - (rows[1]?.pct || 0) : 0;
    const heldMin = s.leaderSince ? (now - s.leaderSince) / 60000 : 0;
    const sinceSwitch = s.lastSwitchAt ? (now - s.lastSwitchAt) / 60000 : Infinity;
    const ready = !!s.leader && s.leader !== s.activeGenre && total >= r.minVotes && lead >= r.leadPts && heldMin >= r.holdMin && sinceSwitch >= r.gapMin;
    return { rows, total, leader: s.leader, leadPts: lead, heldMin, sinceSwitchMin: Number.isFinite(sinceSwitch) ? sinceSwitch : null, ready, active: s.activeGenre };
  }

  switchGenre(genre) {
    this.d.session.activeGenre = genre || null;
    this.d.session.lastSwitchAt = Date.now();
    if (this.settings.genreRule.resetOnSwitch) this.d.genreVotes = {};
    const moved = genre ? this.releaseQueue(genre) : 0;
    this.updateLeader();
    this.changed();
    return { ok: true, queuedVotes: moved };
  }

  // ---------- per-genre suggestion queues ----------
  /** Lined-up songs for a genre, most backed first. */
  genreQueue(genre, deviceId = null) {
    const q = this.d.genreQueues[genre] || {};
    const played = new Set(this.d.session.history.map((h) => h.trackId));
    return Object.entries(q)
      .filter(([id]) => this.trackById.has(id) && !played.has(id) && !this.d.vetoed[id])
      .map(([id, e]) => ({ track: pub(this.trackById.get(id)), n: e.by.length, mine: !!deviceId && e.by.includes(deviceId), t: e.t }))
      .sort((a, b) => b.n - a.n || a.t - b.t);
  }

  /** Back (or line up) a song for a genre that is not playing yet. Free: no vote tokens. Second tap takes your backing off. */
  suggest(deviceId, genre, trackId, { remove = false } = {}) {
    const s = this.settings;
    if (!s.suggestions.enabled && !remove) return { ok: false, error: 'Lining up songs is off tonight' };
    if (!s.enabledGenres.includes(genre)) return { ok: false, error: 'Not in tonight\'s genre list' };
    if (genre === this.d.session.activeGenre) return { ok: false, error: `${genre} is playing now, vote for it on the Tracks tab` };
    const t = this.trackById.get(trackId);
    if (!t || t.source === 'deck') return { ok: false, error: 'Unknown track' };
    if (this.d.session.history.some((h) => h.trackId === trackId)) return { ok: false, error: 'Already played tonight' };
    if (this.d.vetoed[trackId] && !remove) return { ok: false, error: 'The DJ is passing on that one tonight' };
    const q = (this.d.genreQueues[genre] ||= {});
    const e = q[trackId];
    if (remove) {
      if (e) {
        e.by = e.by.filter((d) => d !== deviceId);
        if (!e.by.length) delete q[trackId];
        this.changed();
      }
      return { ok: true };
    }
    if (e?.by.includes(deviceId)) return { ok: true, already: true };
    const mine = Object.values(q).filter((x) => x.by.includes(deviceId)).length;
    if (mine >= s.suggestions.perGuestPerGenre) return { ok: false, error: `You have ${mine} songs lined up for ${genre}, take one off first` };
    if (e) e.by.push(deviceId);
    else q[trackId] = { by: [deviceId], t: Date.now() };
    this.guestStat(deviceId).lineups += 1;
    this.changed();
    return { ok: true };
  }

  /** DJ takes a song out of a genre's line-up. */
  dropSuggestion(genre, trackId) {
    if (this.d.genreQueues[genre]) delete this.d.genreQueues[genre][trackId];
    this.changed();
    return { ok: true };
  }

  /** The genre went live: everyone who backed a lined-up song now has a fresh vote on it (no tokens spent). */
  releaseQueue(genre) {
    const q = this.d.genreQueues[genre];
    if (!q) return 0;
    const now = Date.now();
    const played = new Set(this.d.session.history.map((h) => h.trackId));
    const have = new Set(this.d.votes.map((v) => `${v.trackId}|${v.deviceId}`));
    let n = 0;
    for (const [trackId, e] of Object.entries(q)) {
      if (played.has(trackId) || !this.trackById.has(trackId)) continue;
      for (const deviceId of e.by) {
        if (have.has(`${trackId}|${deviceId}`)) continue;
        this.d.votes.push({ trackId, deviceId, t: now, queued: genre });
        this.d.stats.votes[trackId] = (this.d.stats.votes[trackId] || 0) + 1;
        have.add(`${trackId}|${deviceId}`);
        n += 1;
      }
    }
    return n;
  }

  queueSummary() {
    const out = {};
    for (const g of this.settings.enabledGenres) {
      const list = this.genreQueue(g);
      if (list.length) out[g] = { count: list.length, top: list.slice(0, 5).map((x) => ({ track: x.track, n: x.n })) };
    }
    return out;
  }

  // ---------- chat ----------
  chat(deviceId, text) {
    if (!this.settings.chat.enabled) return { ok: false, error: 'Chat is off' };
    const dev = this.device(deviceId);
    if (dev.muted) return { ok: true }; // muted devices see success but nothing shows
    const now = Date.now();
    if (now - dev.lastChat < CHAT_GAP_MS) return { ok: false, error: 'Slow down a little' };
    let clean = String(text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, CHAT_MAX);
    if (!clean) return { ok: false, error: 'Empty message' };
    for (const w of this.settings.chat.banned) {
      if (!w) continue;
      const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      clean = clean.replace(re, (m) => '*'.repeat(m.length));
    }
    dev.lastChat = now;
    this.d.chat.push({ id: crypto.randomBytes(5).toString('hex'), deviceId, name: dev.name || 'Guest', text: clean, t: now, hidden: false });
    if (this.d.chat.length > CHAT_KEEP) this.d.chat.splice(0, this.d.chat.length - CHAT_KEEP);
    this.changed();
    return { ok: true };
  }

  hideChat(id) {
    const m = this.d.chat.find((c) => c.id === id);
    if (m) m.hidden = true;
    this.changed();
    return { ok: true };
  }

  muteDevice(deviceId, muted = true) {
    this.device(deviceId).muted = muted;
    if (muted) for (const c of this.d.chat) if (c.deviceId === deviceId) c.hidden = true;
    this.changed();
    return { ok: true };
  }

  // ---------- the set ----------
  setFraction() {
    const s = this.d.session;
    if (!s.startedAt) return 0;
    return (Date.now() - s.startedAt) / (this.settings.curve.lengthMin * 60000);
  }

  curve() {
    return defaultCurve(this.settings.curve);
  }

  target() {
    return genreTarget(targetBpm(this.curve(), this.setFraction()), this.d.session.activeGenre);
  }

  startSet() {
    this.d.session.startedAt = Date.now();
    this.changed();
    return { ok: true };
  }

  current() {
    const np = this.d.session.nowPlaying;
    if (!np) return null;
    const t = this.trackById.get(np.trackId);
    return t ? { ...t, playBpm: np.playBpm, playKey: np.playKey } : null;
  }

  mixOpts() {
    const m = this.settings.mixing;
    return { maxPitch: m.maxPitchPct / 100, keyLock: m.keyLock, tempoSigma: m.tempoSigma, maxAhead: m.maxAheadBpm, maxBehind: m.maxBehindBpm };
  }

  lockNext(trackId) {
    if (trackId && !this.trackById.has(trackId)) return { ok: false, error: 'Unknown track' };
    this.d.session.upNext = trackId || null;
    this.changed();
    return { ok: true };
  }

  markPlaying(trackId) {
    const t = this.trackById.get(trackId);
    if (!t) return { ok: false, error: 'Unknown track' };
    const prev = this.current();
    const tr = transition(prev, t, this.mixOpts());
    const playBpm = prev && tr.okTempo ? tr.playBpm : t.bpm;
    const playKey = prev && tr.okTempo ? keyLabel(tr.effKey) : t.key;
    if (!this.d.session.startedAt) this.d.session.startedAt = Date.now();
    this.d.session.nowPlaying = { trackId, startedAt: Date.now(), playBpm: playBpm || null, playKey: playKey && playKey !== '?' ? playKey : null };
    this.d.session.history.push({ trackId, t: Date.now() });
    this.d.votes = this.d.votes.filter((v) => v.trackId !== trackId);
    if (this.d.session.upNext === trackId) this.d.session.upNext = null;
    this.changed();
    return { ok: true };
  }

  /** Try to resolve now playing from the bridge, by Rekordbox id or artist and title. */
  nowPlayingFromBridge({ rbId, title, artist }) {
    let t = rbId ? this.trackById.get(`rb:${rbId}`) : null;
    if (!t && title) {
      const lt = String(title).toLowerCase();
      const la = String(artist || '').toLowerCase();
      t = this.d.library.tracks.find((x) => x.title.toLowerCase() === lt && (!la || x.artist.toLowerCase().includes(la)));
    }
    if (!t) return { ok: false, error: 'Track not in library' };
    if (this.d.session.nowPlaying?.trackId === t.id) return { ok: true, unchanged: true };
    return this.markPlaying(t.id);
  }

  /** Find a library track for what a deck reports; unknown tracks get a temporary entry so the TV can still show them. */
  resolveDeckTrack({ trackId, title, artist, bpm }) {
    if (trackId && this.trackById.has(trackId)) return this.trackById.get(trackId);
    if (!title) return null;
    const want = matchKey({ title, artist });
    const nt = norm(title);
    const lib = this.d.library.tracks;
    const same = lib.filter((t) => t.source !== 'deck' && matchKey(t) === want);
    const hit = same.find((t) => t.art || t.artPath) || same[0] || lib.find((t) => t.source !== 'deck' && norm(t.title) === nt && (!artist || norm(t.artist).includes(norm(artist).split(' ')[0])));
    if (hit) return hit;
    const id = `deck:${want}`;
    if (this.trackById.has(id)) return this.trackById.get(id);
    const t = { id, source: 'deck', title, artist: artist || '', bpm: bpm || null, key: null, genre: '' };
    this.d.library.tracks.push(t);
    this.trackById.set(id, t);
    return t;
  }

  /** A deck has a (new) track loaded. If it is not the live deck, it becomes Up next. */
  deckLoad(n, info) {
    const deck = Number(n);
    if (deck !== 1 && deck !== 2) return { ok: false, error: 'Deck must be 1 or 2' };
    const t = info === null ? null : this.resolveDeckTrack(info);
    if (info !== null && !t) return { ok: false, error: 'Unknown track' };
    this.d.session.decks[deck] = t ? { trackId: t.id, at: Date.now() } : null;
    if (t && this.d.session.liveDeck !== deck && this.d.session.nowPlaying?.trackId !== t.id) this.d.session.upNext = t.id;
    this.changed();
    return { ok: true, trackId: t?.id || null };
  }

  /** A deck became the live (master) deck: its track is now playing, the other deck's track is up next. */
  deckLive(n) {
    const deck = Number(n);
    if (deck !== 1 && deck !== 2) return { ok: false, error: 'Deck must be 1 or 2' };
    const s = this.d.session;
    s.liveDeck = deck;
    const live = s.decks[deck];
    if (live && s.nowPlaying?.trackId !== live.trackId) this.markPlaying(live.trackId);
    const other = s.decks[deck === 1 ? 2 : 1];
    if (other && other.trackId !== live?.trackId && !s.history.some((h) => h.trackId === other.trackId)) s.upNext = other.trackId;
    this.changed();
    return { ok: true };
  }

  /**
   * One tap after each mix: the other deck goes live, and the deck you just left
   * gets the next track (your locked pick, else the crowd's best mixable choice).
   */
  crossfade() {
    const s = this.d.session;
    const from = s.liveDeck || 1;
    const to = from === 1 ? 2 : 1;
    if (!s.liveDeck && !s.decks[1] && s.nowPlaying) s.decks[1] = { trackId: s.nowPlaying.trackId, at: Date.now() };
    if (s.decks[to]) this.deckLive(to);
    else if (!s.liveDeck && s.decks[1]) this.deckLive(1);
    else return { ok: false, error: 'Load a track on the other deck first' };
    const freed = s.liveDeck === 1 ? 2 : 1;
    const next = this.compute().upNext;
    if (next?.track) this.deckLoad(freed, { trackId: next.track.id });
    else this.deckLoad(freed, null);
    return { ok: true, live: s.liveDeck, loaded: next?.track?.title || null };
  }

  /**
   * The LOAD button on the controller was pressed. Without rkbx_link we cannot read the title,
   * so assume it is the pick shown as Up next (your locked one, else the crowd's best mixable choice).
   * rkbx_link, when it runs, reports the real title a moment later and overrides this.
   */
  controllerLoad(n) {
    const deck = Number(n);
    const s = this.d.session;
    if (s.liveDeck === deck) s.liveDeck = null;
    const pick = this.compute().upNext?.track;
    const playingId = s.nowPlaying?.trackId;
    if (!pick || pick.id === playingId) return { ok: false, error: 'No pick to put on that deck' };
    return { ...this.deckLoad(deck, { trackId: pick.id }), title: pick.title };
  }

  /** The master deck's title from rkbx_link: work out which deck that is. */
  masterTrack({ title, artist }) {
    const want = matchKey({ title, artist });
    for (const n of [1, 2]) {
      const d = this.d.session.decks[n];
      const t = d && this.trackById.get(d.trackId);
      if (t && (matchKey(t) === want || norm(t.title) === norm(title))) return this.deckLive(n);
    }
    return { ok: false, error: 'Master track not on a known deck' };
  }

  resetNight() {
    const keep = { settings: this.d.settings, library: this.d.library };
    this.d = { ...emptyData(), ...keep };
    this.d.library.tracks = this.d.library.tracks.filter((t) => !t.requested && !t.suggested && t.source !== 'deck');
    this.reindex();
    this.changed();
    return { ok: true };
  }

  // ---------- derived views ----------
  compute() {
    const now = Date.now();
    const s = this.d.session;
    const pool = this.pool();
    const played = new Set(s.history.map((h) => h.trackId));
    const current = this.current();
    const target = this.target();
    const decayed = this.decayedVotes();
    const raw = this.rawVotes();
    const recentArtists = s.history.slice(-3).map((h) => this.trackById.get(h.trackId)?.artist);
    const active = s.activeGenre;
    const genreJump = !!(active && current && !this.genresOf(current).includes(active));
    const ranked = rank(pool, { current, target, votes: decayed, weights: this.settings.weights, opts: this.mixOpts(), played, recentArtists, genreJump });
    // Fair play: an artist who just played rests before they can come round again
    for (const r of ranked) {
      const rest = this.artistCooldown(r.track);
      if (!rest) continue;
      r.mixable = false;
      r.cooldown = rest;
      r.reasons = `artist rests ${rest} more min · ${r.reasons}`;
    }
    ranked.sort((a, b) => (b.mixable - a.mixable) || (b.score - a.score));
    const onDeck = new Set([1, 2].map((n) => s.decks[n]?.trackId).filter((id) => id && id !== s.nowPlaying?.trackId));
    const recs = ranked.slice(0, 15);
    const mixableTop = ranked.filter((r) => r.mixable).slice(0, 3).map((r) => r.track.id);

    // Crowd board: everything with votes, best first, with an honest status
    const board = [];
    for (const [id, n] of [...raw.entries()].sort((a, b) => (decayed.get(b[0]) || 0) - (decayed.get(a[0]) || 0))) {
      const t = this.trackById.get(id);
      if (!t || played.has(id)) continue;
      const r = ranked.find((x) => x.track.id === id);
      let status = 'later';
      let bridge = null;
      if (onDeck.has(id)) status = 'ondeck';
      else if (r && r.cooldown) status = 'cooldown';
      else if (r && r.mixable) status = mixableTop.includes(id) ? 'soon' : 'mixable';
      else if (r && r.pace) status = 'later';
      else if (current && board.length < 6) {
        const b = findBridge(current, t, pool.filter((p) => !played.has(p.id)), this.mixOpts());
        if (b) {
          status = 'bridge';
          bridge = pub(b);
        }
      }
      if (!current && status === 'later') status = 'soon';
      board.push({ track: pub(t), votes: n, status, bridge, inPool: this.inPool(t) });
      if (board.length >= 12) break;
    }

    const upNextId = s.upNext;
    const suggested = ranked.find((r) => r.mixable);
    const upNext = upNextId ? { track: pub(this.trackById.get(upNextId)), locked: true } : suggested ? { track: pub(suggested.track), locked: false } : null;

    const decks = [1, 2].map((n) => {
      const d = s.decks[n];
      const t = d && this.trackById.get(d.trackId);
      return { n, track: pub(t), live: s.liveDeck === n };
    });
    return {
      now,
      decks,
      hasDecks: decks.some((d) => d.track),
      partyName: this.settings.partyName,
      nowPlaying: current ? { track: pub(current), playBpm: s.nowPlaying.playBpm, playKey: s.nowPlaying.playKey, startedAt: s.nowPlaying.startedAt } : null,
      upNext,
      board,
      recs,
      target: Math.round(target * 10) / 10,
      setFraction: this.setFraction(),
      startedAt: s.startedAt,
      curve: this.curve(),
      genre: this.genreStatus(),
      queues: this.queueSummary(),
      genreJump,
      hints: this.hints(),
      energy: this.energy(this.audience || 0),
      vetoed: this.vetoList().slice(0, 20),
      recapOn: !!this.settings.recap.showGuests,
      poolSize: pool.length,
      history: s.history.slice(-20).map((h) => ({ t: h.t, track: pub(this.trackById.get(h.trackId)) })),
    };
  }
}

/** Public track fields (no file paths). */
export function pub(t) {
  if (!t) return null;
  const art = t.art || (t.artPath ? `/art?id=${encodeURIComponent(t.id)}` : null);
  return { id: t.id, title: t.title, artist: t.artist, bpm: t.bpm, key: t.key, source: t.source, estimated: !!t.estimated, requested: !!t.requested, art };
}
