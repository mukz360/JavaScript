// Library: tracks and playlists from Rekordbox (XML export or the Python bridge) and Spotify.
//
// Track shape:
// { id, source: 'rekordbox' | 'spotify', title, artist, bpm, key, genre, durationSec,
//   spotifyId?, isrc?, estimated?, bpmSource? }
// Playlist shape: { id, source, name, trackIds: [], genre?: string|null, votable: bool }

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXml(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? m;
  });
}

function attrs(s) {
  const o = {};
  const re = /([\w:-]+)="([^"]*)"/g;
  let m;
  while ((m = re.exec(s))) o[m[1]] = decodeXml(m[2]);
  return o;
}

/** Parse a Rekordbox "Export Collection in xml format" file. */
export function parseRekordboxXml(xml) {
  const tracks = [];
  const colStart = xml.indexOf('<COLLECTION');
  const colEnd = xml.indexOf('</COLLECTION>');
  const collection = colStart >= 0 ? xml.slice(colStart, colEnd > 0 ? colEnd : undefined) : '';
  const trackRe = /<TRACK\s([^>]*?)\/?>/g;
  let m;
  while ((m = trackRe.exec(collection))) {
    const a = attrs(m[1]);
    if (!a.TrackID) continue;
    const bpm = parseFloat(a.AverageBpm);
    tracks.push({
      id: `rb:${a.TrackID}`,
      source: 'rekordbox',
      title: a.Name || 'Untitled',
      artist: a.Artist || '',
      bpm: bpm > 0 ? Math.round(bpm * 100) / 100 : null,
      key: a.Tonality || null,
      genre: a.Genre || '',
      durationSec: Number(a.TotalTime) || null,
      location: a.Location || '',
    });
  }

  const playlists = [];
  const plStart = xml.indexOf('<PLAYLISTS');
  if (plStart >= 0) {
    const part = xml.slice(plStart, xml.indexOf('</PLAYLISTS>', plStart));
    const tokRe = /<NODE\s([^>]*?)(\/?)>|<\/NODE>|<TRACK\s([^>]*?)\/?>/g;
    const stack = [];
    let t;
    while ((t = tokRe.exec(part))) {
      if (t[0].startsWith('</NODE')) {
        stack.pop();
      } else if (t[0].startsWith('<NODE')) {
        const a = attrs(t[1]);
        const node = { name: a.Name || '', type: a.Type, trackIds: [] };
        const path = stack.map((n) => n.name).filter((n) => n && n !== 'ROOT');
        if (a.Type === '1') {
          node.pl = { id: `rbpl:${[...path, node.name].join('/')}`, source: 'rekordbox', name: node.name, folder: path.join(' / '), trackIds: node.trackIds };
          playlists.push(node.pl);
        }
        if (t[2] !== '/') stack.push(node);
      } else {
        const a = attrs(t[3]);
        const top = stack[stack.length - 1];
        if (top && top.type === '1' && a.Key) top.trackIds.push(`rb:${a.Key}`);
      }
    }
  }
  return { tracks, playlists };
}

/** Normalise "Artist - Title (Original Mix)" style strings for fuzzy matching. */
export function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\((original|extended|radio|club)( mix| edit| version)?\)/g, '')
    .replace(/\b(feat|ft|featuring)\b.*$/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function matchKey(t) {
  const firstArtist = String(t.artist || '').split(/,|&| x | and /i)[0];
  return `${norm(firstArtist)}|${norm(t.title)}`;
}

/**
 * Give Spotify tracks BPM and key from matching Rekordbox tracks (ISRC first, then artist + title).
 * Mutates and returns the spotify track list.
 */
export function enrichFromRekordbox(spotifyTracks, rbTracks) {
  const byIsrc = new Map();
  const byKey = new Map();
  for (const r of rbTracks) {
    if (!r.bpm && !r.key) continue;
    if (r.isrc) byIsrc.set(r.isrc.toUpperCase(), r);
    byKey.set(matchKey(r), r);
  }
  for (const s of spotifyTracks) {
    const hit = (s.isrc && byIsrc.get(s.isrc.toUpperCase())) || byKey.get(matchKey(s)) ||
      (s.spotifyId && rbTracks.find((r) => r.spotifyId && r.spotifyId === s.spotifyId));
    if (hit && (!s.bpm || s.estimated || !s.key)) {
      s.bpm = hit.bpm;
      s.key = hit.key;
      s.estimated = false;
      s.bpmSource = 'rekordbox';
      if (!s.genre) s.genre = hit.genre;
    }
  }
  return spotifyTracks;
}

/** Genres a track belongs to: its playlists' assigned genres plus its own tag if it is in the shortlist. */
export function trackGenres(track, playlists, shortlist) {
  const out = new Set();
  for (const p of playlists) if (p.genre && p.trackIds.includes(track.id)) out.add(p.genre);
  const tag = norm(track.genre);
  for (const g of shortlist) if (tag && norm(g) === tag) out.add(g);
  return [...out];
}

/** Guess a playlist's genre from its name, e.g. "Tech House bangers" -> "Tech House". Longest match wins. */
export function guessGenre(name, shortlist) {
  const n = ` ${norm(name)} `;
  let best = null;
  for (const g of shortlist) {
    const k = ` ${norm(g)} `;
    if (n.includes(k) && (!best || k.length > ` ${norm(best)} `.length)) best = g;
  }
  if (!best && /\b(dnb|d n b|drum and bass|drum n bass)\b/.test(n)) best = shortlist.find((g) => norm(g) === 'dnb') || null;
  return best;
}
