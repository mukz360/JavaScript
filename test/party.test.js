import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';
import { demoLibrary } from '../server/demo.js';
import { mixHint, safeKeys } from '../server/engine.js';
import { DeckDetector } from '../server/midi.js';
import { artistSet } from '../server/state.js';

function tmpApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crowddj-'));
  return createApp({ dataDir: dir, port: 0 });
}
const dev = (c) => c.repeat(24);

test('harmonic hints: safe keys and mix scores', () => {
  assert.deepEqual(safeKeys('8A').map((k) => k.key), ['8A', '9A', '7A', '8B', '10A']);
  assert.deepEqual(safeKeys('12B').map((k) => k.key), ['12B', '1B', '11B', '12A', '2B']);
  assert.deepEqual(safeKeys(null), []);
  const cur = { bpm: 124, key: '8A' };
  const same = mixHint(cur, { bpm: 124, key: '8A' });
  assert.equal(same.score, 100);
  assert.ok(same.hint.includes('no pitch change'));
  const near = mixHint(cur, { bpm: 126, key: '9A' });
  assert.ok(near.ok && near.score < same.score && near.score > 60);
  const clash = mixHint(cur, { bpm: 124, key: '3B' });
  assert.equal(clash.ok, false);
  assert.equal(clash.score, 40);
  const far = mixHint(cur, { bpm: 140, key: '8A' });
  assert.equal(far.ok, false);
  assert.ok(far.hint.includes('too far to pitch'));
  const half = mixHint(cur, { bpm: 62, key: '8A' });
  assert.ok(half.hint.includes('double time'));
});

test('hints rank the top voted songs by how well they mix from the live deck', () => {
  const app = tmpApp();
  const s = app.store;
  try {
    s.importRekordbox(demoLibrary());
    s.setPlaylist('rbpl:Crowd/House', { votable: true });
    s.settings.fairPlay.artistCooldownMin = 0;
    const pool = s.pool();
    s.markPlaying(pool[0].id);
    for (const [i, t] of pool.slice(1, 6).entries()) s.vote(dev(String.fromCharCode(97 + i)), t.id);
    const h = s.hints();
    assert.equal(h.from.track.id, pool[0].id);
    assert.ok(h.safeKeys.length === 5);
    assert.equal(h.rows.length, 5);
    for (let i = 1; i < h.rows.length; i++) {
      const a = h.rows[i - 1];
      const b = h.rows[i];
      assert.ok(a.ok > b.ok || (a.ok === b.ok && (a.score ?? 0) >= (b.score ?? 0)));
    }
  } finally {
    app.close();
  }
});

test('fair play: artist cooldown, veto with refunds', () => {
  const app = tmpApp();
  const s = app.store;
  try {
    s.importRekordbox(demoLibrary());
    s.setPlaylist('rbpl:Crowd/House', { votable: true });
    s.settings.voting.maxTokens = 5;
    const pool = s.pool();
    const played = pool[0];
    const sameArtist = pool.find((t) => t.id !== played.id && t.artist === played.artist);
    const other = pool.find((t) => !artistSet(t.artist).has(played.artist.toLowerCase()));
    s.markPlaying(played.id);
    if (sameArtist) {
      const r = s.vote(dev('a'), sameArtist.id);
      assert.equal(r.ok, false);
      assert.match(r.error, /back in \d+ min/);
      assert.ok(s.compute().recs.filter((x) => x.track.id === sameArtist.id).every((x) => !x.mixable && x.cooldown));
      s.settings.fairPlay.artistCooldownMin = 0;
      assert.equal(s.vote(dev('a'), sameArtist.id).ok, true);
      s.settings.fairPlay.artistCooldownMin = 30;
    }
    assert.deepEqual([...artistSet('A, B feat. C & D')], ['a', 'b', 'c', 'd']);

    // Veto: votes come off, tokens go back, song closed for the night
    const before = s.device(dev('b')).tokens;
    assert.equal(s.vote(dev('b'), other.id).ok, true);
    assert.equal(s.vote(dev('c'), other.id).ok, true);
    assert.equal(s.device(dev('b')).tokens, before - 1);
    const v = s.veto(other.id);
    assert.equal(v.refunded, 2);
    assert.equal(s.device(dev('b')).tokens, before);
    assert.equal(s.rawVotes().get(other.id), undefined);
    assert.equal(s.inPool(other), false);
    assert.match(s.vote(dev('d'), other.id).error, /passing/);
    assert.equal(s.vetoList()[0].track.id, other.id);
    s.unveto(other.id);
    assert.equal(s.vote(dev('d'), other.id).ok, true);
    // Totals for the recap survive the song being played
    s.markPlaying(other.id);
    assert.ok(s.recap().topVoted.some((x) => x.track.id === other.id && x.votes >= 3));
  } finally {
    app.close();
  }
});

test('reactions: rate limits, mute and the energy meter', () => {
  const app = tmpApp();
  const s = app.store;
  try {
    assert.equal(s.react(dev('a'), '🍕').ok, false);
    assert.equal(s.react(dev('a'), '🔥').ok, true);
    assert.equal(s.react(dev('a'), '🔥').ok, false); // too quick
    s.muteDevice(dev('m'));
    assert.equal(s.react(dev('m'), '🔥').silent, true);
    assert.equal(s.energy(10).score > 0, true);
    // Simulate a busy minute from many phones
    const now = Date.now();
    for (let i = 0; i < 60; i++) s.d.reacts.push({ t: now - i * 900, e: '🙌', d: dev(String.fromCharCode(97 + (i % 10))) });
    const e = s.energy(10);
    assert.ok(e.score > 90, `score ${e.score}`);
    assert.equal(e.trend, 'up');
    assert.equal(e.top, '🙌');
    s.settings.reactions.enabled = false;
    assert.equal(s.react(dev('z'), '🔥').ok, false);
  } finally {
    app.close();
  }
});

test('FLX4 MIDI: LOAD and faders drive the decks', () => {
  let now = 0;
  const events = [];
  const d = new DeckDetector({ holdMs: 2000, now: () => now, onLoad: (n) => events.push(`load${n}`), onLive: (n) => events.push(`live${n}`) });
  try {
    assert.deepEqual(d.handle([0x96, 0x46, 127]), { load: 1 });
    d.handle([0x96, 0x46, 0]); // release is ignored
    d.handle([0x90, 0x0b, 127]); // play deck 1
    assert.equal(d.playing[1], true);
    now = 2500;
    d.handle([0xb6, 0x1f, 0]); // crossfader hard left
    d.handle([0xb6, 0x1f, 0]);
    assert.deepEqual(events, ['load1', 'live1']);
    // Deck 2 comes in: both audible during the blend, then deck 1 fades out
    d.handle([0x96, 0x47, 127]);
    d.handle([0x91, 0x0b, 127]);
    d.handle([0xb6, 0x1f, 64]);
    now = 6000;
    d.evaluate();
    assert.equal(events.includes('live2'), false);
    d.handle([0xb0, 0x13, 0]); // channel 1 fader down
    now = 9000;
    d.evaluate();
    assert.deepEqual(events, ['load1', 'live1', 'load2', 'live2']);
    assert.equal(d.handle([0x80, 0x01, 0x00]), null); // anything else is ignored
  } finally {
    d.close();
  }
});

test('http: controller load picks the next track, reactions reach the TV feed, recap and request cap', async () => {
  const app = tmpApp();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const j = (r) => r.json();
  try {
    const s = app.store;
    s.importRekordbox(demoLibrary());
    s.setPlaylist('rbpl:Crowd/House', { votable: true });
    s.markPlaying(s.pool()[0].id);
    const login = await fetch(`${base}/api/dj/login`, { method: 'POST', body: JSON.stringify({ pin: s.settings.pin }) });
    const dj = login.headers.get('set-cookie').split(';')[0];
    const post = (url, body, cookie = dj) => fetch(`${base}${url}`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(j);

    // Pressing LOAD on deck 2 puts the suggested pick there
    const pick = s.compute().upNext.track.id;
    assert.equal((await post('/api/dj/midi', { msgs: [[0x96, 0x47, 127]] })).used, 1);
    assert.equal(s.d.session.decks[2].trackId, pick);
    assert.equal(s.compute().board.length, 0);

    // A reaction is pushed on the beat feed as a named event
    const ctrl = new AbortController();
    const feed = await fetch(`${base}/pulse`, { signal: ctrl.signal });
    const reader = feed.body.getReader();
    await reader.read();
    const guest = (await fetch(`${base}/api/me`)).headers.get('set-cookie').split(';')[0];
    assert.equal((await post('/api/react', { emoji: '🔥' }, guest)).ok, true);
    let got = '';
    while (!got.includes('event: react')) got += new TextDecoder().decode((await reader.read()).value);
    assert.ok(got.includes('🔥'));
    ctrl.abort();

    // Recap is DJ only until switched on
    assert.equal((await fetch(`${base}/api/recap`).then(j)).ok, false);
    assert.equal((await fetch(`${base}/api/recap`, { headers: { cookie: dj } }).then(j)).played.length, 1);
    await post('/api/dj/settings', { recap: { showGuests: true } });
    const rc = await fetch(`${base}/api/recap`).then(j);
    assert.equal(rc.ok, true);
    assert.ok(rc.totalReactions >= 1);
    const snap = await fetch(`${base}/api/snapshot?view=screen`).then(j);
    assert.ok(snap.recap && snap.energy);
    assert.equal(snap.hints, undefined); // DJ only
    assert.equal(snap.vetoed, undefined);

    // Request cap: guests see how many new requests they have left
    await post('/api/dj/settings', { fairPlay: { requestCap: 2 } });
    assert.equal((await fetch(`${base}/api/me`, { headers: { cookie: guest } }).then(j)).requestsLeft, 2);
    // Playlist needs Spotify
    assert.match((await post('/api/dj/recap/playlist', {})).error, /Spotify/);
  } finally {
    app.close();
  }
});
