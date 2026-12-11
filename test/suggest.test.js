import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';
import { demoLibrary } from '../server/demo.js';

function tmpApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crowddj-'));
  return createApp({ dataDir: dir, port: 0 });
}

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);

test('songs lined up for a genre become votes when that genre goes live', () => {
  const app = tmpApp();
  const s = app.store;
  try {
    s.importRekordbox(demoLibrary());
    s.d.library.playlists.forEach((p) => (p.genre = p.name.replace(' (House)', '')));
    s.settings.sources = { playlists: false, genres: true, openSpotify: false };
    s.settings.enabledGenres = ['House', 'Techno'];
    s.switchGenre('House');

    // A Spotify song nobody has in a playlist, lined up for Techno
    const sp = s.addSuggestedTrack({ id: 'sp:xyz', source: 'spotify', spotifyId: 'xyz', title: 'Warehouse Call', artist: 'Someone', bpm: 132, key: '5A', genre: '' });
    assert.equal(s.inPool(sp), false); // not open while House plays
    assert.equal(s.suggest(A, 'Techno', sp.id).ok, true);
    assert.equal(s.suggest(B, 'Techno', sp.id).ok, true);
    assert.equal(s.suggest(A, 'Techno', sp.id).already, true);
    assert.equal(s.suggest(A, 'House', sp.id).ok, false); // House is playing: vote directly instead
    assert.equal(s.genreQueue('Techno', A)[0].n, 2);
    assert.equal(s.genreQueue('Techno', A)[0].mine, true);
    assert.ok(s.genresOf(sp).includes('Techno'));
    assert.equal(s.compute().queues.Techno.count, 1);

    // Per guest limit
    s.settings.suggestions.perGuestPerGenre = 1;
    const other = s.d.library.tracks.find((t) => s.genresOf(t).includes('House'));
    assert.equal(s.suggest(A, 'Techno', other.id).ok, false);
    s.settings.suggestions.perGuestPerGenre = 5;
    assert.equal(s.suggest(A, 'Techno', other.id).ok, true);
    // Taking your backing off removes the song when nobody else backs it
    assert.equal(s.suggest(A, 'Techno', other.id, { remove: true }).ok, true);
    assert.equal(s.genreQueue('Techno').length, 1);

    // Tokens are untouched by lining up
    assert.equal(s.device(A).tokens, s.settings.voting.maxTokens);

    // Switch to Techno: the lined-up song is open and already has both votes
    const r = s.switchGenre('Techno');
    assert.equal(r.queuedVotes, 2);
    assert.equal(s.inPool(s.trackById.get(sp.id)), true);
    assert.equal(s.rawVotes().get(sp.id), 2);
    const board = s.compute().board;
    assert.equal(board[0].track.id, sp.id);
    assert.equal(board[0].votes, 2);

    // Switching away and back does not double count
    s.switchGenre('House');
    assert.equal(s.switchGenre('Techno').queuedVotes, 0);
    assert.equal(s.rawVotes().get(sp.id), 2);

    // A Spotify resync keeps lined-up songs; a new night clears them
    s.importSpotify({ tracks: [], playlists: [] });
    assert.ok(s.trackById.has(sp.id));
    s.resetNight();
    assert.equal(s.trackById.has(sp.id), false);
    assert.deepEqual(s.d.genreQueues, {});
  } finally {
    app.close();
  }
});

test('http: line up a library song for another genre', async () => {
  const app = tmpApp();
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const s = app.store;
    s.importRekordbox(demoLibrary());
    s.settings.enabledGenres = ['House', 'Techno'];
    s.switchGenre('House');
    const cookie = (await fetch(`${base}/api/me`)).headers.get('set-cookie').split(';')[0];
    const t = s.d.library.tracks[0];
    const found = await (await fetch(`${base}/api/suggest/search?q=${encodeURIComponent(t.title)}`, { headers: { cookie } })).json();
    assert.ok(found.tracks.some((x) => x.id === t.id));
    const post = (body) => fetch(`${base}/api/suggest`, { method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    assert.equal((await post({ genre: 'Techno', trackId: t.id })).ok, true);
    assert.equal((await post({ genre: 'Techno', trackId: 'sp:never-searched' })).ok, false);
    const q = await (await fetch(`${base}/api/suggest/queue?genre=Techno`, { headers: { cookie } })).json();
    assert.equal(q.tracks.length, 1);
    assert.equal(q.tracks[0].mine, true);
    // Off switch
    s.settings.suggestions.enabled = false;
    assert.equal((await post({ genre: 'Techno', trackId: s.d.library.tracks[1].id })).ok, false);
    assert.equal((await post({ genre: 'Techno', trackId: t.id, remove: true })).ok, true); // can still take it off
  } finally {
    app.close();
  }
});
