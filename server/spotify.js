// Spotify Web API: PKCE login (no client secret needed), your playlists, and search.
// Spotify gives no BPM or key to new apps, so tracks get those from Rekordbox,
// GetSongBPM (estimated) or a manual edit on the DJ console.

import fs from 'node:fs';
import crypto from 'node:crypto';

const AUTH = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
// playlist-modify-* lets the end of night recap save a playlist of the night to your account
const SCOPES = 'playlist-read-private playlist-read-collaborative user-read-private playlist-modify-public playlist-modify-private';

export class Spotify {
  constructor(tokenFile, getClientId, redirectUri) {
    this.tokenFile = tokenFile;
    this.getClientId = getClientId;
    this.redirectUri = redirectUri;
    this.tok = null;
    this.pending = new Map(); // state -> verifier
    this.searchCache = new Map();
    try {
      this.tok = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
    } catch {
      this.tok = null;
    }
  }

  get connected() {
    return !!this.tok?.refresh_token;
  }

  /** Logged in with permission to create playlists (older logins need a reconnect). */
  get canWritePlaylists() {
    return this.connected && /playlist-modify-(public|private)/.test(this.tok?.scope || '');
  }

  loginUrl() {
    const clientId = this.getClientId();
    if (!clientId) throw new Error('Add your Spotify Client ID on the DJ console first');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(12).toString('hex');
    this.pending.set(state, verifier);
    const q = new URLSearchParams({ client_id: clientId, response_type: 'code', redirect_uri: this.redirectUri, code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES, state });
    return `${AUTH}/authorize?${q}`;
  }

  async callback(code, state) {
    const verifier = this.pending.get(state);
    if (!verifier) throw new Error('Login expired, try again');
    this.pending.delete(state);
    const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri, client_id: this.getClientId(), code_verifier: verifier });
    await this.tokenRequest(body);
  }

  async tokenRequest(body) {
    const r = await fetch(`${AUTH}/api/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    const j = await r.json();
    if (!r.ok) throw new Error(`Spotify token error: ${j.error_description || j.error || r.status}`);
    this.tok = { ...this.tok, ...j, expires_at: Date.now() + (j.expires_in - 60) * 1000 };
    fs.writeFileSync(this.tokenFile, JSON.stringify(this.tok), { mode: 0o600 });
  }

  async token() {
    if (!this.connected) throw new Error('Spotify is not connected');
    if (Date.now() >= (this.tok.expires_at || 0)) {
      await this.tokenRequest(new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.tok.refresh_token, client_id: this.getClientId() }));
    }
    return this.tok.access_token;
  }

  disconnect() {
    this.tok = null;
    try {
      fs.unlinkSync(this.tokenFile);
    } catch {}
  }

  async get(pathOrUrl) {
    const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${API}${pathOrUrl}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(url, { headers: { Authorization: `Bearer ${await this.token()}` } });
      if (r.status === 429) {
        const wait = Number(r.headers.get('retry-after') || 2);
        await new Promise((res) => setTimeout(res, wait * 1000));
        continue;
      }
      if (!r.ok) {
        const err = new Error(`Spotify ${r.status} on ${url.replace(API, '')}`);
        err.status = r.status;
        throw err;
      }
      return r.json();
    }
    throw new Error('Spotify rate limit, try again in a minute');
  }

  async send(method, path, body) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(`${API}${path}`, { method, headers: { Authorization: `Bearer ${await this.token()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r.status === 429) {
        await new Promise((res) => setTimeout(res, Number(r.headers.get('retry-after') || 2) * 1000));
        continue;
      }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const err = new Error(`Spotify ${r.status} on ${path}: ${j.error?.message || 'request failed'}`);
        err.status = r.status;
        throw err;
      }
      return j;
    }
    throw new Error('Spotify rate limit, try again in a minute');
  }

  /** Find the Spotify version of a track from Rekordbox (by ISRC when we have it, else title and artist). */
  async findTrack({ title, artist, isrc }) {
    if (isrc) {
      const hit = (await this.search(`isrc:${isrc}`))[0];
      if (hit) return hit;
    }
    const main = String(artist || '').split(/,|&| feat\.?| ft\.?/i)[0].trim();
    const cleanTitle = String(title || '').replace(/\s*[([](original|extended|radio|club)[^)\]]*[)\]]/gi, '').trim();
    const hits = await this.search(`track:${cleanTitle} artist:${main}`);
    const n = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return hits.find((h) => n(h.title).startsWith(n(cleanTitle).slice(0, 12)) && n(h.artist).includes(n(main).slice(0, 8))) || null;
  }

  /** Create a playlist on your account and fill it. Uses the February 2026 endpoints (/me/playlists, /items). */
  async createPlaylist(name, description, uris, { isPublic = true } = {}) {
    const p = await this.send('POST', '/me/playlists', { name, description, public: isPublic });
    for (let i = 0; i < uris.length; i += 100) await this.send('POST', `/playlists/${p.id}/items`, { uris: uris.slice(i, i + 100) });
    return { id: p.id, url: p.external_urls?.spotify || `https://open.spotify.com/playlist/${p.id}`, name: p.name };
  }

  async me() {
    return this.get('/me');
  }

  /** Your own and followed playlists, with their tracks. Only playlists you own are loaded by default. */
  async playlists({ ownOnly = true } = {}) {
    const me = await this.me();
    const lists = [];
    let next = '/me/playlists?limit=50';
    while (next) {
      const page = await this.get(next);
      for (const p of page.items || []) if (p && (!ownOnly || p.owner?.id === me.id)) lists.push(p);
      next = page.next;
    }
    const tracks = new Map();
    const playlists = [];
    for (const p of lists) {
      const ids = [];
      let url = `/playlists/${p.id}/items?limit=50`;
      let triedLegacy = false;
      while (url) {
        let page;
        try {
          page = await this.get(url);
        } catch (e) {
          // Older API path, in case /items is not available to this app
          if (e.status === 404 && !triedLegacy) {
            triedLegacy = true;
            url = `/playlists/${p.id}/tracks?limit=50`;
            continue;
          }
          throw e;
        }
        for (const it of page.items || []) {
          const tr = it.track || it.item;
          if (!tr || tr.type !== 'track' || !tr.id) continue;
          const t = toTrack(tr);
          tracks.set(t.id, t);
          ids.push(t.id);
        }
        url = page.next;
      }
      playlists.push({ id: `sppl:${p.id}`, source: 'spotify', name: p.name, folder: 'Spotify', trackIds: ids });
    }
    return { tracks: [...tracks.values()], playlists, user: me.display_name || me.id };
  }

  async search(q) {
    const key = q.toLowerCase().trim();
    const hit = this.searchCache.get(key);
    if (hit && Date.now() - hit.t < 10 * 60000) return hit.v;
    const j = await this.get(`/search?type=track&limit=10&q=${encodeURIComponent(q)}`);
    const v = (j.tracks?.items || []).filter(Boolean).map(toTrack);
    this.searchCache.set(key, { t: Date.now(), v });
    if (this.searchCache.size > 500) this.searchCache.delete(this.searchCache.keys().next().value);
    return v;
  }
}

export function toTrack(tr) {
  return {
    id: `sp:${tr.id}`,
    source: 'spotify',
    spotifyId: tr.id,
    title: tr.name,
    artist: (tr.artists || []).map((a) => a.name).join(', '),
    isrc: tr.external_ids?.isrc || null,
    durationSec: tr.duration_ms ? Math.round(tr.duration_ms / 1000) : null,
    art: tr.album?.images?.slice(-1)[0]?.url || null,
    bpm: null,
    key: null,
    estimated: false,
    genre: '',
  };
}

/** Optional BPM and key lookup from GetSongBPM (free API key with attribution). Marked as estimated. */
export async function lookupBpm(apiKey, title, artist) {
  if (!apiKey) return null;
  const lookup = `song:${title} artist:${String(artist).split(',')[0]}`;
  const url = `https://api.getsong.co/search/?api_key=${encodeURIComponent(apiKey)}&type=both&lookup=${encodeURIComponent(lookup)}`;
  try {
    const r = await fetch(url);
    if (!r.ok) return null;
    const j = await r.json();
    const s = Array.isArray(j.search) ? j.search[0] : null;
    if (!s) return null;
    return { bpm: Number(s.tempo) || null, key: s.key_of || null };
  } catch {
    return null;
  }
}
