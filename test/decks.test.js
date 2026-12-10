import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseOsc, encodeOsc, DeckFollower } from '../server/osc.js';
import { Store } from '../server/state.js';
import { createApp } from '../server/index.js';
import { demoLibrary } from '../server/demo.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cdj-'));

test('osc: parse messages and bundles', () => {
  const m = parseOsc(encodeOsc('/1/track/title', 'Night Drive'));
  assert.deepEqual(m, [{ address: '/1/track/title', args: ['Night Drive'] }]);
  const f = parseOsc(encodeOsc('/2/bpm/original', 124.5))[0];
  assert.equal(f.args[0], 124.5);
  const a = encodeOsc('/1/track/artist', 'X');
  const b = encodeOsc('/master/track/title', 'Y');
  const size = (buf) => { const s = Buffer.alloc(4); s.writeInt32BE(buf.length); return s; };
  const bundle = Buffer.concat([Buffer.from('#bundle\0'), Buffer.alloc(8), size(a), a, size(b), b]);
  assert.deepEqual(parseOsc(bundle).map((x) => x.address), ['/1/track/artist', '/master/track/title']);
  assert.deepEqual(parseOsc(Buffer.from('junk')), []);
});

test('osc: deck follower reports once titles settle', async () => {
  const decks = [];
  const masters = [];
  const f = new DeckFollower({ onDeck: (n, i) => decks.push([n, i]), onMaster: (i) => masters.push(i), settleMs: 10 });
  f.handle({ address: '/1/track/title', args: ['Night Drive'] });
  f.handle({ address: '/1/track/artist', args: ['Sample Artist'] });
  f.handle({ address: '/1/bpm/original', args: [124] });
  f.handle({ address: '/master/track/title', args: ['Night Drive'] });
  f.handle({ address: '/1/time', args: [12.3] }); // ignored
  await new Promise((r) => setTimeout(r, 30));
  f.handle({ address: '/1/track/title', args: ['Night Drive'] }); // repeat, no new report
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(decks.length, 1);
  assert.deepEqual(decks[0], [1, { title: 'Night Drive', artist: 'Sample Artist', bpm: 124 }]);
  assert.equal(masters.length, 1);
  f.close();
});

test('decks: load, go live, unknown tracks and artwork links', () => {
  const store = new Store(path.join(tmp(), 'state.json'));
  const lib = demoLibrary();
  store.importRekordbox(lib);
  const [a, b] = lib.tracks;
  a.artPath = '/nowhere/a.jpg';
  // Matching by title and artist, as rkbx_link reports it
  assert.equal(store.deckLoad(1, { title: a.title, artist: a.artist }).trackId, a.id);
  store.deckLive(1);
  assert.equal(store.d.session.nowPlaying.trackId, a.id);
  store.deckLoad(2, { trackId: b.id });
  assert.equal(store.d.session.upNext, b.id);
  let c = store.compute();
  assert.equal(c.hasDecks, true);
  assert.equal(c.decks[0].live, true);
  assert.equal(c.decks[0].track.art, `/art?id=${encodeURIComponent(a.id)}`);
  // Crossfade to deck 2
  store.deckLive(2);
  assert.equal(store.d.session.nowPlaying.trackId, b.id);
  assert.equal(store.d.session.history.length, 2);
  // A track not in the library still shows, but never enters the vote pool
  const r = store.deckLoad(1, { title: 'Mystery Edit', artist: 'Someone', bpm: 125 });
  const t = store.trackById.get(r.trackId);
  assert.equal(t.source, 'deck');
  assert.equal(store.inPool(t), false);
  c = store.compute();
  assert.equal(c.decks[0].track.title, 'Mystery Edit');
  store.deckLoad(1, null);
  assert.equal(store.compute().decks[0].track, null);
  assert.equal(store.deckLoad(3, { trackId: a.id }).ok, false);
  store.resetNight();
  assert.ok(!store.d.library.tracks.some((x) => x.source === 'deck'));
  assert.equal(store.compute().hasDecks, false);
});

test('http: DJ deck buttons, bridge decks and artwork route', async () => {
  const dir = tmp();
  const app = createApp({ dataDir: dir, port: 0 });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const lib = demoLibrary();
    const png = path.join(dir, 'cover.png');
    fs.writeFileSync(png, Buffer.from('89504e470d0a1a0a', 'hex'));
    lib.tracks[0].artPath = png;
    lib.tracks[1].artPath = '/etc/passwd';
    app.store.importRekordbox(lib);
    const login = await fetch(`${base}/api/dj/login`, { method: 'POST', body: JSON.stringify({ pin: app.store.settings.pin }) });
    const dj = login.headers.get('set-cookie').split(';')[0];
    const post = (u, body, headers = { cookie: dj }) => fetch(base + u, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    assert.equal((await post('/api/dj/deck', { n: 1, trackId: lib.tracks[0].id, live: true })).ok, true);
    assert.equal(app.store.d.session.nowPlaying.trackId, lib.tracks[0].id);
    const bt = { 'x-bridge-token': app.store.settings.bridgeToken };
    assert.equal((await post('/api/bridge/decks', { decks: [{ n: 2, title: lib.tracks[2].title, artist: lib.tracks[2].artist }], master: 2 }, bt)).ok, true);
    assert.equal(app.store.d.session.nowPlaying.trackId, lib.tracks[2].id);
    const snap = await (await fetch(`${base}/api/snapshot?view=screen`)).json();
    assert.equal(snap.decks[1].live, true);
    const art = await fetch(`${base}${snap.decks[0].track.art}`);
    assert.equal(art.status, 200);
    assert.equal(art.headers.get('content-type'), 'image/png');
    const bad = await fetch(`${base}/art?id=${encodeURIComponent(lib.tracks[1].id)}`);
    assert.equal(bad.status, 404);
  } finally {
    app.close();
  }
});

test('decks: one tap crossfade flips decks and loads the next pick', () => {
  const store = new Store(path.join(tmp(), 'state.json'));
  const lib = demoLibrary();
  store.importRekordbox(lib);
  store.setPlaylist('rbpl:Crowd/House', { votable: true });
  assert.equal(store.crossfade().ok, false); // nothing playing yet
  const first = lib.tracks.find((t) => t.genre === 'House');
  store.markPlaying(first.id);
  let r = store.crossfade(); // first tap: start decks
  assert.equal(r.live, 1);
  const d2 = store.d.session.decks[2];
  assert.ok(d2 && d2.trackId !== first.id);
  r = store.crossfade(); // mixed into deck 2
  assert.equal(r.live, 2);
  assert.equal(store.d.session.nowPlaying.trackId, d2.trackId);
  const d1 = store.d.session.decks[1];
  assert.ok(d1 && d1.trackId !== first.id && d1.trackId !== d2.trackId);
  assert.equal(store.compute().decks[0].live, false);
});
