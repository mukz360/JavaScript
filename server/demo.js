// Demo library so you can see every screen working before connecting Rekordbox or Spotify.
// All titles and artists are invented sample data.

const WORDS = ['Night', 'Drive', 'Glow', 'Pulse', 'Velvet', 'Signal', 'Orbit', 'Sunset', 'Echo', 'Motion', 'Static', 'Bloom', 'Tide', 'Neon', 'Shadow', 'Groove', 'Fever', 'Gravity', 'Mirror', 'Lift'];
const ARTISTS = ['Sample Artist', 'Demo Collective', 'Placeholder', 'Test Pattern', 'Mock Unit', 'Example Sound', 'Dummy Club', 'Stand In'];
const GENRES = {
  House: [120, 128, ['8A', '9A', '7A', '8B', '10A', '9B']],
  'Deep House': [118, 124, ['5A', '6A', '4A', '5B', '7A']],
  'Tech House': [123, 128, ['8A', '9A', '10A', '11A', '9B']],
  Techno: [126, 134, ['1A', '2A', '12A', '3A', '1B']],
  DnB: [170, 175, ['6A', '7A', '5A', '8A']],
  Latino: [92, 104, ['4A', '5A', '4B', '6A']],
  'Groove House': [120, 126, ['9A', '10A', '9B', '11A']],
  Disco: [112, 124, ['10B', '11B', '9B', '10A', '12B']],
};

function rng(seed) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

export function demoLibrary() {
  const r = rng(42);
  const tracks = [];
  const playlists = [];
  let id = 1;
  for (const [genre, [lo, hi, keys]] of Object.entries(GENRES)) {
    const ids = [];
    for (let i = 0; i < 9; i++) {
      const title = `${WORDS[Math.floor(r() * WORDS.length)]} ${WORDS[Math.floor(r() * WORDS.length)]}`;
      const t = {
        id: `rb:${id}`,
        source: 'rekordbox',
        title,
        artist: ARTISTS[Math.floor(r() * ARTISTS.length)],
        bpm: Math.round((lo + r() * (hi - lo)) * 10) / 10,
        key: keys[Math.floor(r() * keys.length)],
        genre,
        durationSec: 300 + Math.floor(r() * 120),
      };
      tracks.push(t);
      ids.push(t.id);
      id += 1;
    }
    playlists.push({ id: `rbpl:Crowd/${genre}`, source: 'rekordbox', name: genre, folder: 'Crowd', trackIds: ids });
  }
  // A "Spotify" playlist with a few tracks lacking BPM, to show estimated and unknown states
  const sp = [];
  for (let i = 0; i < 6; i++) {
    const t = { id: `sp:demo${i}`, source: 'spotify', spotifyId: `demo${i}`, title: `${WORDS[(i * 3) % WORDS.length]} Anthem`, artist: ARTISTS[i % ARTISTS.length], bpm: i < 3 ? 124 + i : null, key: i < 3 ? ['8A', '9A', '8B'][i] : null, estimated: i < 3, bpmSource: i < 3 ? 'getsongbpm' : null, genre: '' };
    tracks.push(t);
    sp.push(t.id);
  }
  playlists.push({ id: 'sppl:demo', source: 'spotify', name: 'Party Favourites (House)', folder: 'Spotify', trackIds: sp });
  return { tracks, playlists };
}

// Simple generated cover art so the demo shows artwork without any network access
function demoArt(seed, label) {
  const hues = [350, 20, 200, 260, 160, 300, 40, 220];
  const h = hues[seed % hues.length];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h},80%,60%)"/><stop offset="1" stop-color="hsl(${(h + 70) % 360},70%,25%)"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/><circle cx="50" cy="50" r="${18 + (seed % 5) * 4}" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="3"/><text x="8" y="92" font-family="sans-serif" font-size="11" font-weight="700" fill="#fff">${label}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

export function seedDemo(store) {
  const { tracks, playlists } = demoLibrary();
  tracks.forEach((t, i) => { if (!t.art && i % 4 !== 3) t.art = demoArt(i, t.genre ? t.genre.toUpperCase() : 'SPOTIFY'); });
  store.d.library.tracks = tracks;
  store.d.library.playlists = playlists.map((p) => ({ ...p, votable: true, genre: p.name.includes('(House)') ? 'House' : p.name }));
  store.d.library.importedAt = Date.now();
  store.reindex();
  store.d.session.activeGenre = 'House';
  store.d.session.startedAt = Date.now() - 50 * 60000;
  const house = tracks.filter((t) => t.genre === 'House');
  store.markPlaying(house[0].id);
  store.deckLoad(1, { trackId: house[0].id });
  store.deckLive(1);
  store.deckLoad(2, { trackId: house[1].id });
  const names = ['Sam', 'Priya', 'Jo', 'Alex', 'Leah', 'Tom'];
  names.forEach((n, i) => {
    const did = `demo${i}`.padEnd(24, '0');
    store.device(did).name = n;
    store.d.votes.push({ trackId: house[1 + (i % 3)].id, deviceId: did, t: Date.now() - i * 60000 });
    if (i < 4) store.d.votes.push({ trackId: tracks[20 + i].id, deviceId: did, t: Date.now() - 120000 });
    store.d.genreVotes[did] = i < 3 ? 'Tech House' : i < 5 ? 'House' : 'DnB';
  });
  store.d.chat.push(
    { id: 'c1', deviceId: 'demo0'.padEnd(24, '0'), name: 'Sam', text: 'this tune!!', t: Date.now() - 90000, hidden: false },
    { id: 'c2', deviceId: 'demo1'.padEnd(24, '0'), name: 'Priya', text: 'tech house next please', t: Date.now() - 60000, hidden: false },
    { id: 'c3', deviceId: 'demo3'.padEnd(24, '0'), name: 'Alex', text: 'bass is unreal', t: Date.now() - 30000, hidden: false },
  );
  // Totals for the recap and a few emoji taps for the energy meter
  for (const v of store.d.votes) {
    store.d.stats.votes[v.trackId] = (store.d.stats.votes[v.trackId] || 0) + 1;
    store.guestStat(v.deviceId).votes += 1;
  }
  const emojis = store.settings.reactions.emojis;
  for (let i = 0; i < 14; i++) {
    const did = `demo${i % 6}`.padEnd(24, '0');
    const e = emojis[i % 3];
    store.d.reacts.push({ t: Date.now() - (14 - i) * 3500, e, d: did });
    store.d.stats.emojis[e] = (store.d.stats.emojis[e] || 0) + 1;
    store.guestStat(did).reactions += 1;
  }
  store.d.session.leader = 'Tech House';
  store.d.session.leaderSince = Date.now() - 3 * 60000;
  store.changed();
}
