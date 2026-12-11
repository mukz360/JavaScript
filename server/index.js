// Crowd DJ queue server. No dependencies: Node 18+ only.
// Serves /vote (phones), /screen (TV) and /dj (you), pushes live updates with Server-Sent Events.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Store, pub, ALL_GENRES } from './state.js';
import { parseRekordboxXml } from './library.js';
import { Spotify, lookupBpm, toTrack } from './spotify.js';
import { parseKey, keyLabel } from './engine.js';
import { DeckFollower, listenOsc } from './osc.js';
import { Pulse } from './pulse.js';
import { DeckDetector } from './midi.js';

const require = createRequire(import.meta.url);
const qrcode = require('./vendor/qrcode.cjs');
qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.DATA_DIR || path.join(ROOT, 'data');
const PORT = Number(process.env.PORT || 3000);
fs.mkdirSync(DATA, { recursive: true });

export function createApp({ dataDir = DATA, port = PORT, demo = false, osc = false } = {}) {
  const store = new Store(path.join(dataDir, 'state.json'));
  if (demo && !store.d.library.tracks.length) {
    // eslint-disable-next-line no-use-before-define
    import('./demo.js').then((m) => m.seedDemo(store));
  }
  const spotify = new Spotify(path.join(dataDir, 'spotify-token.json'), () => store.settings.spotifyClientId || process.env.SPOTIFY_CLIENT_ID || '', `http://127.0.0.1:${port}/spotify/callback`);
  const djSessions = new Set();
  const clients = new Set();
  const searchSeen = new Map(); // spotify id -> track, for open requests
  const pulse = new Pulse();

  // ---------- decks from rkbx_link (OSC) ----------
  const deckFeed = { lastAt: null, port: null, error: null };
  let oscSock = null;
  let follower = null;
  if (osc && store.settings.decks.oscEnabled) {
    const follow = (fn) => (...a) => {
      deckFeed.lastAt = Date.now();
      if (store.settings.decks.followDecks) fn(...a);
    };
    follower = new DeckFollower({
      onDeck: follow((n, info) => {
        const r = store.deckLoad(n, info);
        const t = r.ok && store.trackById.get(r.trackId);
        // A track we have never seen: borrow artwork (and a BPM if missing) from Spotify search when connected
        if (t && t.source === 'deck' && !t.art && spotify.connected) {
          spotify.search(`${t.title} ${t.artist}`).then((hits) => {
            const h = hits && hits[0];
            if (!h) return;
            t.art = h.art || null;
            store.changed();
          }).catch(() => {});
        }
      }),
      onMaster: follow((info) => store.masterTrack(info)),
    });
    deckFeed.port = store.settings.decks.oscPort;
    oscSock = listenOsc(deckFeed.port, '127.0.0.1', (m) => {
      deckFeed.lastAt = Date.now();
      follower.handle(m);
      pulse.osc(m);
    });
    oscSock.on('error', (e) => { deckFeed.error = e.message; });
  }
  // ---------- DDJ-FLX4 over MIDI (Web MIDI in the DJ console, or bridge/flx4_midi.py) ----------
  // rkbx_link reads the real titles from Rekordbox, so while it is live it wins and MIDI only reports
  const oscFresh = () => deckFeed.lastAt && Date.now() - deckFeed.lastAt < 10000;
  const midiFeed = { lastAt: null, last: null };
  const detector = new DeckDetector({
    holdMs: store.settings.midi.holdSec * 1000,
    onLoad: (n) => {
      if (!store.settings.midi.enabled || oscFresh()) return;
      const r = store.controllerLoad(n);
      midiFeed.last = r.ok ? `LOAD deck ${n}: ${r.title}` : `LOAD deck ${n}: ${r.error}`;
    },
    onLive: (n) => {
      if (!store.settings.midi.enabled || oscFresh()) return;
      if (store.d.session.decks[n]) store.deckLive(n);
      midiFeed.last = `Deck ${n} is live`;
    },
  });
  const midiIn = (msgs) => {
    let n = 0;
    for (const m of Array.isArray(msgs) ? msgs.slice(0, 200) : []) {
      if (!Array.isArray(m) || m.length < 3) continue;
      if (detector.handle(m)) n += 1;
    }
    midiFeed.lastAt = Date.now();
    return { ok: true, used: n };
  };

  const ART_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

  // ---------- helpers ----------
  const lanIp = () => {
    for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
    return '127.0.0.1';
  };
  const voteUrl = () => store.settings.publicUrl || `http://${lanIp()}:${port}/vote`;
  const recapUrl = () => {
    const v = voteUrl();
    return /\/vote\/?$/.test(v) ? v.replace(/\/vote\/?$/, '/recap') : `${v.replace(/\/$/, '')}/recap`;
  };
  const qrCache = new Map();
  const qrSvg = (text) => {
    if (!text) return null;
    if (qrCache.has(text)) return qrCache.get(text);
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    const svg = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    qrCache.set(text, svg);
    return svg;
  };
  const wifiString = () => {
    const w = store.settings.wifi;
    if (!w.ssid) return null;
    const esc = (s) => String(s).replace(/([\\;,:"])/g, '\\$1');
    return `WIFI:T:${w.password ? w.type || 'WPA' : 'nopass'};S:${esc(w.ssid)};P:${esc(w.password)};;`;
  };
  const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
  const deviceId = (req, res) => {
    let id = cookies(req).did;
    if (!id || !/^[a-f0-9]{24}$/.test(id)) {
      id = crypto.randomBytes(12).toString('hex');
      res.setHeader('Set-Cookie', `did=${id}; Path=/; Max-Age=31536000; SameSite=Lax`);
    }
    return id;
  };
  const isDj = (req) => djSessions.has(cookies(req).dj);
  const isBridge = (req) => req.headers['x-bridge-token'] === store.settings.bridgeToken;
  const send = (res, code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  const readBody = (req, limit = 1e6) =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) {
          reject(new Error('Body too large'));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });
  const json = async (req) => {
    const b = await readBody(req);
    return b ? JSON.parse(b) : {};
  };

  // ---------- views ----------
  const visibleChat = (forDj) => {
    const cut = Date.now() - store.settings.chat.delaySec * 1000;
    return store.d.chat
      .filter((c) => forDj || (!c.hidden && c.t <= cut))
      .slice(forDj ? -60 : -30)
      .map((c) => (forDj ? c : { id: c.id, name: c.name, text: c.text, t: c.t }));
  };
  const publicSettings = () => {
    const s = store.settings;
    return { reactions: s.reactions.enabled ? s.reactions.emojis : [], requestCap: s.fairPlay.requestCap, recap: !!s.recap.showGuests, openSpotify: s.sources.openSpotify, suggestions: s.suggestions.enabled, perGuestPerGenre: s.suggestions.perGuestPerGenre, spotifySearch: spotify.connected, freeze: s.freeze, chat: s.chat.enabled, followGenre: s.followGenre, enabledGenres: s.enabledGenres, partyName: s.partyName };
  };
  const personal = (did) => {
    const dev = store.device(did);
    const v = store.settings.voting;
    const nextIn = dev.tokens >= v.maxTokens ? 0 : Math.max(0, Math.ceil((dev.lastRegen + v.regenMin * 60000 - Date.now()) / 1000));
    const left = store.requestsLeft(did);
    return { requestsLeft: Number.isFinite(left) ? left : null, name: dev.name, tokens: dev.tokens, maxTokens: v.maxTokens, nextTokenIn: nextIn, myVotes: store.d.votes.filter((x) => x.deviceId === did).map((x) => x.trackId), myGenre: store.d.genreVotes[did] || null };
  };
  const djExtras = () => ({
    settings: store.settings,
    playlists: store.d.library.playlists.map((p) => ({ id: p.id, source: p.source, name: p.name, folder: p.folder || '', count: p.trackIds.length, votable: p.votable, genre: p.genre || null })),
    library: { tracks: store.d.library.tracks.length, rekordbox: store.d.library.tracks.filter((t) => t.source === 'rekordbox').length, spotify: store.d.library.tracks.filter((t) => t.source === 'spotify').length, spotifyNoBpm: store.d.library.tracks.filter((t) => t.source === 'spotify' && !t.bpm).length, importedAt: store.d.library.importedAt },
    spotify: { connected: spotify.connected, hasClientId: !!(store.settings.spotifyClientId || process.env.SPOTIFY_CLIENT_ID), redirectUri: spotify.redirectUri },
    devices: Object.keys(store.d.devices).length,
    deckFeed: { ...deckFeed, listening: !!oscSock && !deckFeed.error },
    midiFeed: { ...midiFeed, ...detector.status(), rkbxWins: !!oscFresh() },
    spotifyPlaylists: spotify.canWritePlaylists,
    recapPlaylist: store.d.recapPlaylist,
    voteUrl: voteUrl(),
    allGenres: ALL_GENRES,
    recs: undefined,
  });

  let snapshot = null;
  const build = () => {
    const c = store.compute();
    const { recs, hints, vetoed, ...pubPart } = c;
    snapshot = {
      pub: { ...pubPart, settings: publicSettings(), chat: visibleChat(false), recap: store.settings.recap.showGuests ? store.recap() : null },
      recs: recs.map((r) => ({ ...r, track: pub(r.track) })),
      hints,
      vetoed,
      genreRule: store.settings.genreRule,
    };
    return snapshot;
  };
  const payloadFor = (cl) => {
    const s = snapshot || build();
    if (cl.view === 'dj') return { ...s.pub, recs: s.recs, hints: s.hints, vetoed: s.vetoed, chat: visibleChat(true), dj: { ...djExtras(), genreRule: s.genreRule } };
    if (cl.view === 'screen') return { ...s.pub, qrRecap: s.pub.recap ? qrSvg(recapUrl()) : null, recapUrl: recapUrl(), voteUrl: voteUrl(), qrVote: qrSvg(voteUrl()), qrWifi: qrSvg(wifiString()), wifiName: store.settings.wifi.ssid || '' };
    return { ...s.pub, me: personal(cl.did) };
  };
  let pushTimer = null;
  const broadcast = () => {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      build();
      for (const cl of clients) {
        if (cl.view === 'dj' && !djSessions.has(cl.djToken)) continue;
        cl.res.write(`data: ${JSON.stringify(payloadFor(cl))}\n\n`);
      }
    }, 120);
  };
  store.onChange(broadcast);
  const audience = () => {
    let n = 0;
    for (const cl of clients) if (cl.view === 'vote') n += 1;
    return n;
  };
  const tick = setInterval(() => {
    store.updateLeader();
    store.audience = audience();
    store.sampleEnergy(store.audience);
    broadcast();
  }, 5000);

  // ---------- live beat feed for the TV visuals ----------
  const pulseClients = new Set();
  const pulsePayload = () => {
    const np = store.d.session.nowPlaying;
    const cur = store.current();
    const fallback = (np && np.playBpm) || (cur && cur.bpm) || store.target();
    const v = store.settings.visuals;
    return { ...pulse.state(fallback), visuals: { mode: v.mode, style: v.style, intensity: v.intensity } };
  };
  const pushPulse = () => {
    if (!pulseClients.size) return;
    const msg = `data: ${JSON.stringify(pulsePayload())}\n\n`;
    for (const res of pulseClients) res.write(msg);
  };
  let audioPushAt = 0;
  // Emoji taps go straight to the TV on the beat feed, not through the full state broadcast
  const pushReact = (emoji) => {
    const msg = `event: react\ndata: ${JSON.stringify({ e: emoji })}\n\n`;
    for (const res of pulseClients) res.write(msg);
  };
  pulse.on((kind) => {
    const now = Date.now();
    if (kind === 'audio' && now - audioPushAt < 40) return; // at most 25 a second
    audioPushAt = now;
    pushPulse();
  });
  store.onChange(pushPulse);
  const pulseTick = setInterval(pushPulse, 2000);

  // ---------- static ----------
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
  const serveFile = (res, file) => {
    const full = path.join(ROOT, 'public', file);
    if (!full.startsWith(path.join(ROOT, 'public')) || !fs.existsSync(full)) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(full).pipe(res);
  };

  // ---------- routes ----------
  const routes = {
    'GET /': (req, res) => {
      res.writeHead(302, { Location: '/vote' });
      res.end();
    },
    'GET /vote': (req, res) => {
      deviceId(req, res);
      serveFile(res, 'vote.html');
    },
    'GET /screen': (req, res) => serveFile(res, 'screen.html'),
    'GET /recap': (req, res) => serveFile(res, 'recap.html'),
    'GET /api/recap': (req, res) => {
      if (!store.settings.recap.showGuests && !isDj(req)) return send(res, 200, { ok: false, error: 'The recap appears here when the DJ wraps up the night' });
      send(res, 200, { ok: true, ...store.recap() });
    },
    'POST /api/react': async (req, res) => {
      const r = store.react(deviceId(req, res), String((await json(req)).emoji || ''));
      if (r.ok && !r.silent) pushReact(r.emoji);
      send(res, 200, r);
    },
    'GET /dj': (req, res) => serveFile(res, 'dj.html'),
    'GET /art': (req, res, url) => {
      const t = store.trackById.get(url.searchParams.get('id') || '');
      const file = t?.artPath;
      const type = file && ART_TYPES[path.extname(file).toLowerCase()];
      if (!type || !fs.existsSync(file)) return send(res, 404, { error: 'No artwork' });
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'max-age=86400' });
      fs.createReadStream(file).pipe(res);
    },

    'GET /events': (req, res, url) => {
      const view = ['vote', 'screen', 'dj'].includes(url.searchParams.get('view')) ? url.searchParams.get('view') : 'vote';
      const did = view === 'vote' ? deviceId(req, res) : null;
      if (view === 'dj' && !isDj(req)) return send(res, 401, { error: 'PIN needed' });
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 3000\n\n');
      const cl = { res, view, did, djToken: cookies(req).dj };
      clients.add(cl);
      res.write(`data: ${JSON.stringify(payloadFor(cl))}\n\n`);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => {
        clearInterval(ping);
        clients.delete(cl);
      });
    },
    'GET /pulse': (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 2000\n\n');
      res.write(`data: ${JSON.stringify(pulsePayload())}\n\n`);
      pulseClients.add(res);
      req.on('close', () => pulseClients.delete(res));
    },
    // Fallback for browsers without EventSource (some older TVs)
    'GET /api/snapshot': (req, res, url) => {
      const view = url.searchParams.get('view') === 'screen' ? 'screen' : 'vote';
      send(res, 200, payloadFor({ view, did: view === 'vote' ? deviceId(req, res) : null }));
    },

    // ----- guests -----
    'GET /api/me': (req, res) => send(res, 200, personal(deviceId(req, res))),
    'POST /api/name': async (req, res) => send(res, 200, store.setName(deviceId(req, res), (await json(req)).name)),
    'GET /api/pool': (req, res, url) => {
      const genre = url.searchParams.get('genre');
      let list = store.searchPool(url.searchParams.get('q'), 400);
      if (genre) list = list.filter((t) => store.genresOf(t).includes(genre));
      send(res, 200, { tracks: list.slice(0, 60).map(pub), total: list.length });
    },
    'POST /api/vote': async (req, res) => send(res, 200, store.vote(deviceId(req, res), String((await json(req)).trackId || ''))),
    'GET /api/spotify/search': async (req, res, url) => {
      if (!store.settings.sources.openSpotify) return send(res, 200, { tracks: [], off: true });
      const q = String(url.searchParams.get('q') || '').slice(0, 80);
      if (q.length < 2) return send(res, 200, { tracks: [] });
      try {
        const found = await spotify.search(q);
        for (const t of found) searchSeen.set(t.id, t);
        send(res, 200, { tracks: found.map((t) => ({ ...pub(store.trackById.get(t.id) || t), inLibrary: store.trackById.has(t.id) })) });
      } catch (e) {
        send(res, 200, { tracks: [], error: e.message });
      }
    },
    'POST /api/request': async (req, res) => {
      if (!store.settings.sources.openSpotify) return send(res, 200, { ok: false, error: 'Open requests are off' });
      const { trackId } = await json(req);
      const did = deviceId(req, res);
      let t = store.trackById.get(trackId);
      if (store.d.vetoed[trackId]) return send(res, 200, { ok: false, error: 'The DJ is passing on that one tonight' });
      // A brand new song (or one not open yet) counts against this guest's request cap
      const isNew = !t || (!store.inPool(t) && !t.suggested);
      if (isNew && store.requestsLeft(did) <= 0) return send(res, 200, { ok: false, error: `That's your ${store.settings.fairPlay.requestCap} requests for tonight. You can still vote for songs already up.` });
      if (!t) {
        const seen = searchSeen.get(trackId);
        if (!seen) return send(res, 200, { ok: false, error: 'Search again, that result expired' });
        t = store.addRequestedTrack(seen);
        if (!t.bpm && store.settings.getSongBpmKey) {
          lookupBpm(store.settings.getSongBpmKey, t.title, t.artist).then((r) => {
            if (r && !t.bpm) {
              Object.assign(t, { bpm: r.bpm, key: keyLabel(parseKey(r.key)) === '?' ? null : keyLabel(parseKey(r.key)), estimated: true, bpmSource: 'getsongbpm' });
              store.changed();
            }
          });
        }
      }
      const r = store.vote(did, t.id);
      if (r.ok && isNew) store.noteRequest(did);
      send(res, 200, r);
    },
    // ----- line up songs for a genre that is not playing yet -----
    'GET /api/suggest/queue': (req, res, url) => {
      const genre = String(url.searchParams.get('genre') || '');
      send(res, 200, { genre, tracks: store.genreQueue(genre, deviceId(req, res)) });
    },
    // Whole library plus a full Spotify search (independent of the open requests switch)
    'GET /api/suggest/search': async (req, res, url) => {
      if (!store.settings.suggestions.enabled) return send(res, 200, { tracks: [], off: true });
      const q = String(url.searchParams.get('q') || '').slice(0, 80);
      if (q.length < 2) return send(res, 200, { tracks: [] });
      const n = q.toLowerCase();
      const local = store.d.library.tracks.filter((t) => t.source !== 'deck' && `${t.title} ${t.artist}`.toLowerCase().includes(n)).slice(0, 8);
      const seenIds = new Set(local.map((t) => t.id));
      let found = [];
      let error = null;
      if (spotify.connected) {
        try {
          found = (await spotify.search(q)).filter((t) => !seenIds.has(t.id));
          for (const t of found) searchSeen.set(t.id, t);
        } catch (e) {
          error = e.message;
        }
      }
      const out = [...local.map((t) => ({ ...pub(t), inLibrary: true })), ...found.map((t) => ({ ...pub(store.trackById.get(t.id) || t), inLibrary: store.trackById.has(t.id) }))];
      send(res, 200, { tracks: out, spotify: spotify.connected, error });
    },
    'POST /api/suggest': async (req, res) => {
      const { genre, trackId, remove } = await json(req);
      const did = deviceId(req, res);
      let t = store.trackById.get(trackId);
      if (!t && !remove) {
        const seen = searchSeen.get(trackId);
        if (!seen) return send(res, 200, { ok: false, error: 'Search again, that result expired' });
        if (!store.settings.suggestions.enabled) return send(res, 200, { ok: false, error: 'Lining up songs is off tonight' });
        t = store.addSuggestedTrack(seen);
        if (!t.bpm && store.settings.getSongBpmKey) {
          lookupBpm(store.settings.getSongBpmKey, t.title, t.artist).then((r) => {
            if (r && !t.bpm) {
              Object.assign(t, { bpm: r.bpm, key: keyLabel(parseKey(r.key)) === '?' ? null : keyLabel(parseKey(r.key)), estimated: true, bpmSource: 'getsongbpm' });
              store.changed();
            }
          });
        }
      }
      send(res, 200, store.suggest(did, String(genre || ''), String(trackId || ''), { remove: !!remove }));
    },
    'POST /api/genre': async (req, res) => send(res, 200, store.genreVote(deviceId(req, res), (await json(req)).genre || null)),
    'POST /api/chat': async (req, res) => send(res, 200, store.chat(deviceId(req, res), (await json(req)).text)),

    // ----- DJ -----
    'POST /api/dj/login': async (req, res) => {
      const { pin } = await json(req);
      if (String(pin) !== String(store.settings.pin)) {
        await new Promise((r) => setTimeout(r, 800));
        return send(res, 200, { ok: false, error: 'Wrong PIN' });
      }
      const tok = crypto.randomBytes(18).toString('hex');
      djSessions.add(tok);
      res.setHeader('Set-Cookie', `dj=${tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
      send(res, 200, { ok: true });
    },
    'POST /api/dj/logout': (req, res) => {
      djSessions.delete(cookies(req).dj);
      send(res, 200, { ok: true });
    },
  };

  const djRoutes = {
    'POST /api/dj/settings': async (req) => {
      const patch = await json(req);
      delete patch.bridgeToken;
      const s = store.settings;
      const merge = (base, p) => {
        for (const [k, v] of Object.entries(p)) {
          if (v && typeof v === 'object' && !Array.isArray(v) && typeof base[k] === 'object') merge(base[k], v);
          else base[k] = v;
        }
      };
      merge(s, patch);
      if (patch.pin !== undefined) s.pin = String(patch.pin).replace(/\D/g, '').slice(0, 8) || s.pin;
      s.enabledGenres = s.enabledGenres.filter((g) => s.genreShortlist.includes(g));
      const v = s.visuals;
      if (!['off', 'background', 'full'].includes(v.mode)) v.mode = 'off';
      if (!['kaleido', 'tunnel', 'liquid'].includes(v.style)) v.style = 'kaleido';
      v.intensity = Math.max(0, Math.min(1, Number(v.intensity) || 0));
      s.fairPlay.requestCap = Math.max(0, Math.min(50, Math.round(Number(s.fairPlay.requestCap) || 0)));
      s.fairPlay.artistCooldownMin = Math.max(0, Math.min(240, Number(s.fairPlay.artistCooldownMin) || 0));
      s.reactions.perMin = Math.max(1, Math.min(120, Math.round(Number(s.reactions.perMin) || 20)));
      s.midi.holdSec = Math.max(0.5, Math.min(10, Number(s.midi.holdSec) || 2));
      detector.holdMs = s.midi.holdSec * 1000;
      store.updateLeader();
      store.changed();
      return { ok: true };
    },
    'POST /api/dj/playlist': async (req) => {
      const { id, ...patch } = await json(req);
      return store.setPlaylist(id, patch);
    },
    'POST /api/dj/start': async () => store.startSet(),
    'POST /api/dj/next': async (req) => store.lockNext((await json(req)).trackId || null),
    'POST /api/dj/playing': async (req) => store.markPlaying((await json(req)).trackId),
    'POST /api/dj/crossfade': async () => store.crossfade(),
    'POST /api/dj/deck': async (req) => {
      const { n, trackId, live, clear } = await json(req);
      if (clear) return store.deckLoad(n, null);
      if (trackId) {
        const r = store.deckLoad(n, { trackId });
        if (!r.ok || !live) return r;
      }
      return live ? store.deckLive(n) : { ok: false, error: 'Nothing to do' };
    },
    'POST /api/dj/pulse': async (req) => {
      pulse.audio(await json(req));
      return { ok: true };
    },
    'POST /api/dj/genre': async (req) => store.switchGenre((await json(req)).genre || null),
    'POST /api/dj/suggestion/drop': async (req) => {
      const { genre, trackId } = await json(req);
      return store.dropSuggestion(String(genre || ''), String(trackId || ''));
    },
    'POST /api/dj/veto': async (req) => {
      const { trackId, undo } = await json(req);
      return undo ? store.unveto(String(trackId || '')) : store.veto(String(trackId || ''));
    },
    'POST /api/dj/midi': async (req) => midiIn((await json(req)).msgs),
    'POST /api/dj/recap/playlist': async () => {
      if (!spotify.connected) return { ok: false, error: 'Connect Spotify first' };
      if (!spotify.canWritePlaylists) return { ok: false, error: 'Reconnect Spotify once (Library and sources) so the app may create playlists' };
      const rc = store.recap();
      const list = rc.played.length ? rc.played.map((p) => store.trackById.get(p.track.id)) : rc.topVoted.map((p) => store.trackById.get(p.track.id));
      const uris = [];
      const missing = [];
      for (const t of list) {
        if (!t) continue;
        let sid = t.spotifyId || (t.id.startsWith('sp:') ? t.id.slice(3) : null);
        if (!sid) {
          try {
            const hit = await spotify.findTrack(t);
            sid = hit?.spotifyId || null;
          } catch {
            sid = null;
          }
        }
        if (sid) uris.push(`spotify:track:${sid}`);
        else missing.push(`${t.title} – ${t.artist}`);
      }
      if (!uris.length) return { ok: false, error: 'None of tonight\'s songs were found on Spotify' };
      const day = new Date(rc.date || Date.now()).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
      const pl = await spotify.createPlaylist(`${rc.partyName || 'Party'} · ${day}`, `What we danced to, ${rc.played.length || uris.length} songs picked with the crowd. Made with Crowd DJ.`, [...new Set(uris)]);
      store.d.recapPlaylist = { ...pl, count: new Set(uris).size, missing, at: Date.now() };
      store.changed();
      return { ok: true, ...store.d.recapPlaylist };
    },
    'POST /api/dj/chat/hide': async (req) => store.hideChat((await json(req)).id),
    'POST /api/dj/mute': async (req) => store.muteDevice((await json(req)).deviceId, true),
    'POST /api/dj/track': async (req) => {
      const { id, bpm, key } = await json(req);
      return store.editTrack(id, { bpm, key });
    },
    'GET /api/dj/library': async (req, res, url) => {
      const q = String(url.searchParams.get('q') || '').toLowerCase();
      const list = store.d.library.tracks.filter((t) => !q || `${t.title} ${t.artist}`.toLowerCase().includes(q)).slice(0, 50);
      return { tracks: list.map((t) => ({ ...pub(t), inPool: store.inPool(t), genres: store.genresOf(t), bpmSource: t.bpmSource || (t.source === 'rekordbox' ? 'rekordbox' : null) })) };
    },
    'POST /api/dj/import/rekordbox-xml': async (req) => {
      const xml = await readBody(req, 300e6);
      const parsed = parseRekordboxXml(xml);
      if (!parsed.tracks.length) return { ok: false, error: 'No tracks found. Use File > Export Collection in xml format in Rekordbox.' };
      return { ok: true, ...store.importRekordbox(parsed) };
    },
    'POST /api/dj/spotify/sync': async () => {
      const r = await spotify.playlists();
      const res = store.importSpotify(r);
      return { ok: true, user: r.user, ...res };
    },
    'POST /api/dj/spotify/disconnect': async () => {
      spotify.disconnect();
      store.changed();
      return { ok: true };
    },
    'POST /api/dj/lookup-missing': async () => {
      const key = store.settings.getSongBpmKey;
      if (!key) return { ok: false, error: 'Add a GetSongBPM API key first' };
      const votableIds = new Set(store.d.library.playlists.filter((p) => p.votable).flatMap((p) => p.trackIds));
      const todo = store.d.library.tracks.filter((t) => t.source === 'spotify' && !t.bpm && votableIds.has(t.id)).slice(0, 60);
      let found = 0;
      for (const t of todo) {
        const r = await lookupBpm(key, t.title, t.artist);
        if (r?.bpm) {
          const k = parseKey(r.key);
          Object.assign(t, { bpm: r.bpm, key: k ? keyLabel(k) : null, estimated: true, bpmSource: 'getsongbpm' });
          found += 1;
        }
        await new Promise((ok) => setTimeout(ok, 350));
      }
      store.changed();
      return { ok: true, checked: todo.length, found };
    },
    'POST /api/dj/reset': async () => store.resetNight(),
    'GET /spotify/login': async (req, res) => {
      res.writeHead(302, { Location: spotify.loginUrl() });
      res.end();
      return null;
    },
  };

  const bridgeRoutes = {
    'POST /api/bridge/library': async (req) => {
      const body = JSON.parse(await readBody(req, 300e6));
      return { ok: true, ...store.importRekordbox({ tracks: body.tracks || [], playlists: body.playlists || [] }) };
    },
    'POST /api/bridge/midi': async (req) => midiIn((await json(req)).msgs),
    'POST /api/bridge/now-playing': async (req) => store.nowPlayingFromBridge(await json(req)),
    'POST /api/bridge/decks': async (req) => {
      // { decks: [{ n, trackId? , title?, artist?, bpm? }], master?: n }
      const body = await json(req);
      for (const d of body.decks || []) store.deckLoad(d.n, d.trackId ? { trackId: d.trackId } : d);
      if (body.master) store.deckLive(body.master);
      return { ok: true };
    },
    'GET /api/bridge/summary': async () => {
      const s = snapshot || build();
      return { ...s.pub, recs: s.recs.slice(0, 10), chat: undefined };
    },
    'POST /api/bridge/action': async (req) => {
      const { action, trackId, genre, patch } = await json(req);
      if (action === 'lock_next') return store.lockNext(trackId);
      if (action === 'mark_playing') return store.markPlaying(trackId);
      if (action === 'switch_genre') return store.switchGenre(genre);
      if (action === 'veto') return store.veto(trackId);
      if (action === 'set_sources' && patch) {
        Object.assign(store.settings.sources, patch.sources || {});
        if (patch.combine) store.settings.combine = patch.combine;
        store.changed();
        return { ok: true };
      }
      return { ok: false, error: 'Unknown action' };
    },
    'GET /api/bridge/search': async (req, res, url) => {
      const q = String(url.searchParams.get('q') || '').toLowerCase();
      return { tracks: store.d.library.tracks.filter((t) => `${t.title} ${t.artist}`.toLowerCase().includes(q)).slice(0, 25).map((t) => ({ ...pub(t), inPool: store.inPool(t) })) };
    },
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const key = `${req.method} ${url.pathname}`;
    try {
      if (url.pathname.startsWith('/static/') && req.method === 'GET') return serveFile(res, url.pathname.slice(8));
      if (key === 'GET /spotify/callback') {
        try {
          await spotify.callback(url.searchParams.get('code'), url.searchParams.get('state'));
          const r = await spotify.playlists();
          store.importSpotify(r);
          res.writeHead(302, { Location: '/dj#spotify-ok' });
        } catch (e) {
          res.writeHead(302, { Location: `/dj#spotify-error` });
          console.error('Spotify login failed:', e.message);
        }
        return res.end();
      }
      if (routes[key]) return await routes[key](req, res, url);
      if (djRoutes[key]) {
        if (!isDj(req)) return send(res, 401, { error: 'PIN needed' });
        const out = await djRoutes[key](req, res, url);
        if (out !== null) send(res, 200, out);
        return;
      }
      if (bridgeRoutes[key]) {
        if (!isBridge(req)) return send(res, 401, { error: 'Bad bridge token' });
        return send(res, 200, await bridgeRoutes[key](req, res, url));
      }
      send(res, 404, { error: 'Not found' });
    } catch (e) {
      console.error(key, e);
      if (!res.headersSent) send(res, 500, { ok: false, error: e.message });
    }
  });

  return { server, store, spotify, pulse, close: () => { clearInterval(tick); clearInterval(pulseTick); for (const r of pulseClients) r.end(); follower?.close(); detector.close(); oscSock?.close(); server.close(); for (const c of clients) c.res.end(); }, voteUrl };
}

// Start when run directly
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const demo = process.argv.includes('--demo');
  const app = createApp({ demo, osc: true, dataDir: demo ? path.join(DATA, 'demo') : DATA });
  app.server.listen(PORT, '0.0.0.0', () => {
    const s = app.store.settings;
    console.log('\n  Crowd DJ is running');
    console.log(`  Guests:   ${app.voteUrl()}`);
    console.log(`  TV:       ${app.voteUrl().replace(/\/vote$/, '/screen')}`);
    console.log(`  You:      http://127.0.0.1:${PORT}/dj   PIN ${s.pin}`);
    console.log(`  Bridge token (for bridge/ and mcp/): ${s.bridgeToken}`);
    if (app.store.settings.decks.oscEnabled) console.log(`  Listening for rkbx_link deck info (OSC) on 127.0.0.1:${app.store.settings.decks.oscPort}`);
    if (demo) console.log('  Demo mode: sample library loaded, data kept in data/demo');
    console.log('');
  });
}
