import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';
import { parseRekordboxXml } from '../server/library.js';
import { demoLibrary } from '../server/demo.js';

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0"><COLLECTION Entries="3">
<TRACK TrackID="1" Name="Night Drive" Artist="Sample Artist" Genre="House" AverageBpm="124.00" Tonality="8A" TotalTime="300"/>
<TRACK TrackID="2" Name="Lift &amp; Glow" Artist="Demo Collective" Genre="Tech House" AverageBpm="125.50" Tonality="Am" TotalTime="320"><TEMPO Inizio="0" Bpm="125.50"/></TRACK>
<TRACK TrackID="3" Name="Far Away" Artist="Placeholder" Genre="DnB" AverageBpm="174.00" Tonality="6A" TotalTime="280"/>
</COLLECTION><PLAYLISTS><NODE Type="0" Name="ROOT" Count="1"><NODE Type="0" Name="Crowd" Count="1">
<NODE Name="House" Type="1" KeyType="0" Entries="2"><TRACK Key="1"/><TRACK Key="2"/></NODE>
</NODE></NODE></PLAYLISTS></DJ_PLAYLISTS>`;

test('parses a Rekordbox XML export with playlists in folders', () => {
  const { tracks, playlists } = parseRekordboxXml(XML);
  assert.equal(tracks.length, 3);
  assert.equal(tracks[1].title, 'Lift & Glow');
  assert.equal(tracks[1].bpm, 125.5);
  assert.equal(playlists.length, 1);
  assert.equal(playlists[0].name, 'House');
  assert.equal(playlists[0].folder, 'Crowd');
  assert.deepEqual(playlists[0].trackIds, ['rb:1', 'rb:2']);
});

function tmpApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crowddj-'));
  return createApp({ dataDir: dir, port: 0 });
}

test('pool modes, votes, tokens and genre switching', () => {
  const app = tmpApp();
  const s = app.store;
  try {
    s.importRekordbox(demoLibrary());
    s.d.library.playlists.forEach((p) => (p.genre = p.name.replace(' (House)', '')));
    // Nothing votable yet with playlists only
    s.settings.sources = { playlists: true, genres: false, openSpotify: false };
    assert.equal(s.pool().length, 0);
    s.setPlaylist('rbpl:Crowd/House', { votable: true });
    assert.equal(s.pool().length, 9);
    // Either: playlists or enabled genres
    s.settings.sources.genres = true;
    s.settings.enabledGenres = ['Techno'];
    s.settings.combine = 'either';
    assert.equal(s.pool().length, 18);
    s.settings.combine = 'both';
    assert.equal(s.pool().length, 0);
    s.settings.combine = 'either';
    // Follow active genre narrows the pool
    s.switchGenre('Techno');
    assert.ok(s.pool().every((t) => s.genresOf(t).includes('Techno')));
    s.switchGenre(null);

    // Votes use tokens and cannot repeat
    const id = s.pool()[0].id;
    const dev = 'a'.repeat(24);
    assert.equal(s.vote(dev, id).ok, true);
    assert.equal(s.vote(dev, id).ok, false);
    assert.equal(s.vote(dev, s.pool()[1].id).ok, true);
    assert.equal(s.vote(dev, s.pool()[2].id).ok, false); // out of tokens (2 by default)
    s.settings.freeze = true;
    assert.equal(s.vote('b'.repeat(24), id).ok, false);
    s.settings.freeze = false;

    // Genre vote readiness respects lead, hold time and minimum votes
    s.settings.enabledGenres = ['House', 'Techno'];
    s.genreVote('c'.repeat(24), 'House');
    s.genreVote('d'.repeat(24), 'House');
    s.genreVote('e'.repeat(24), 'Techno');
    s.d.session.leaderSince = Date.now() - 10 * 60000;
    assert.equal(s.genreStatus().ready, false); // switched moments ago, gap rule blocks it
    s.d.session.lastSwitchAt = Date.now() - 30 * 60000;
    assert.equal(s.genreStatus().leader, 'House');
    assert.equal(s.genreStatus().ready, true);
    s.switchGenre('House');
    assert.equal(s.genreStatus().ready, false);
    assert.equal(s.genreStatus().total, 0); // reset on switch

    // Playing a track clears its votes and the engine keeps working
    s.markPlaying(id);
    assert.equal(s.rawVotes().get(id), undefined);
    const c = s.compute();
    assert.ok(c.recs.length > 0);
    assert.ok(c.recs.every((r) => r.track.id !== id));
  } finally {
    app.close();
  }
});

test('chat filters words, rate limits and respects mute', () => {
  const app = tmpApp();
  const s = app.store;
  try {
    s.settings.chat.banned = ['badword'];
    const dev = 'f'.repeat(24);
    assert.equal(s.chat(dev, 'what a badword tune').ok, true);
    assert.equal(s.d.chat[0].text, 'what a ******* tune');
    assert.equal(s.chat(dev, 'again').ok, false); // too fast
    s.muteDevice(dev);
    assert.equal(s.d.chat[0].hidden, true);
  } finally {
    app.close();
  }
});

test('http: guest flow and DJ PIN protection', async () => {
  const app = tmpApp();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    app.store.importRekordbox(demoLibrary());
    app.store.setPlaylist('rbpl:Crowd/House', { votable: true });
    const r1 = await fetch(`${base}/api/me`);
    const cookie = r1.headers.get('set-cookie').split(';')[0];
    const pool = await (await fetch(`${base}/api/pool`, { headers: { cookie } })).json();
    assert.ok(pool.tracks.length > 0);
    const v = await (await fetch(`${base}/api/vote`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ trackId: pool.tracks[0].id }) })).json();
    assert.equal(v.ok, true);
    const denied = await fetch(`${base}/api/dj/start`, { method: 'POST' });
    assert.equal(denied.status, 401);
    const bad = await (await fetch(`${base}/api/dj/login`, { method: 'POST', body: JSON.stringify({ pin: 'nope' }) })).json();
    assert.equal(bad.ok, false);
    const login = await fetch(`${base}/api/dj/login`, { method: 'POST', body: JSON.stringify({ pin: app.store.settings.pin }) });
    const dj = login.headers.get('set-cookie').split(';')[0];
    const ok = await (await fetch(`${base}/api/dj/start`, { method: 'POST', headers: { cookie: dj } })).json();
    assert.equal(ok.ok, true);
    const snap = await (await fetch(`${base}/api/snapshot?view=screen`)).json();
    assert.ok(snap.qrVote.startsWith('<svg'));
    assert.equal(snap.board.length, 1);
    const br = await fetch(`${base}/api/bridge/summary`);
    assert.equal(br.status, 401);
  } finally {
    app.close();
  }
});
