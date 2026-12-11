#!/usr/bin/env node
// MCP server for Crowd DJ: lets Claude see the crowd's votes and the engine's picks, and act on them.
// Speaks MCP over stdio (JSON-RPC, one message per line). No dependencies.
// It talks to the running app over HTTP with the bridge token, so start `npm start` first.
//
// Claude Desktop config (claude_desktop_config.json):
//   "crowd-dj": { "command": "node", "args": ["/path/to/repo/mcp/server.js"],
//                 "env": { "CROWD_DJ_URL": "http://127.0.0.1:3000", "CROWD_DJ_TOKEN": "<bridge token>" } }

import readline from 'node:readline';

const BASE = process.env.CROWD_DJ_URL || 'http://127.0.0.1:3000';
const TOKEN = process.env.CROWD_DJ_TOKEN || '';

async function call(method, path, body) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', 'x-bridge-token': TOKEN }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) throw new Error('Bad or missing CROWD_DJ_TOKEN (see DJ console > Settings)');
  return r.json();
}

const fmt = (t) => (t ? `${t.artist} - ${t.title} [${t.bpm ? Math.round(t.bpm) + ' BPM' : '? BPM'}, ${t.key || '?'}${t.estimated ? ', est.' : ''}] (${t.id})` : 'none');

const TOOLS = [
  { name: 'get_now_playing', description: 'What is playing, what is up next, the target BPM now and how far through the set we are.', inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const s = await call('GET', '/api/bridge/summary');
      return [`Now playing: ${s.nowPlaying ? fmt(s.nowPlaying.track) + ` at ${s.nowPlaying.playBpm} BPM` : 'nothing'}`, `Up next: ${s.upNext ? fmt(s.upNext.track) + (s.upNext.locked ? ' (locked)' : ' (suggested)') : 'none'}`, `Target BPM now: ${s.target}`, `Set progress: ${s.startedAt ? Math.round(Math.min(1, s.setFraction) * 100) + '%' : 'not started'}`, `Active genre: ${s.genre.active || 'none'}`].join('\n');
    } },
  { name: 'get_recommendations', description: 'The engine\'s ranked picks for the next track, with votes, key move, pitch and tempo reasons.', inputSchema: { type: 'object', properties: { limit: { type: 'number' } } },
    run: async ({ limit = 8 }) => {
      const s = await call('GET', '/api/bridge/summary');
      return s.recs.slice(0, limit).map((r, i) => `${i + 1}. ${fmt(r.track)} votes=${Math.round(r.votes * 10) / 10} ${r.mixable ? 'MIXES' : 'does not mix now'} - ${r.reasons}`).join('\n') || 'No candidates in the pool.';
    } },
  { name: 'get_vote_board', description: 'Tracks the crowd voted for, with status (soon, mixable, needs a bridge track, later).', inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const s = await call('GET', '/api/bridge/summary');
      return s.board.map((b) => `${b.votes} votes: ${fmt(b.track)} - ${b.status}${b.bridge ? ` via ${fmt(b.bridge)}` : ''}`).join('\n') || 'No votes yet.';
    } },
  { name: 'get_genre_vote', description: 'Live genre vote tallies and whether a switch is ready.', inputSchema: { type: 'object', properties: {} },
    run: async () => {
      const g = (await call('GET', '/api/bridge/summary')).genre;
      return `${g.rows.map((r) => `${r.genre}: ${r.pct}% (${r.n})`).join(', ')}\nActive: ${g.active || 'none'}; leader: ${g.leader || 'none'}; ready to switch: ${g.ready}`;
    } },
  { name: 'search_library', description: 'Search all tracks (Rekordbox and Spotify) by title or artist.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    run: async ({ query }) => (await call('GET', `/api/bridge/search?q=${encodeURIComponent(query)}`)).tracks.map((t) => `${fmt(t)}${t.inPool ? ' [open for votes]' : ''}`).join('\n') || 'No matches.' },
  { name: 'lock_next', description: 'Lock a track as Up next on the TV. Use a track id from another tool.', inputSchema: { type: 'object', properties: { trackId: { type: 'string' } }, required: ['trackId'] },
    run: async ({ trackId }) => JSON.stringify(await call('POST', '/api/bridge/action', { action: 'lock_next', trackId })) },
  { name: 'mark_playing', description: 'Tell the app a track is now playing.', inputSchema: { type: 'object', properties: { trackId: { type: 'string' } }, required: ['trackId'] },
    run: async ({ trackId }) => JSON.stringify(await call('POST', '/api/bridge/action', { action: 'mark_playing', trackId })) },
  { name: 'switch_genre', description: 'Set the active genre (empty to clear).', inputSchema: { type: 'object', properties: { genre: { type: 'string' } } },
    run: async ({ genre }) => JSON.stringify(await call('POST', '/api/bridge/action', { action: 'switch_genre', genre: genre || null })) },
  { name: 'set_sources', description: 'Turn pick sources on or off: playlists, genres, openSpotify (booleans), and combine mode (either, both, playlists, genres).', inputSchema: { type: 'object', properties: { playlists: { type: 'boolean' }, genres: { type: 'boolean' }, openSpotify: { type: 'boolean' }, combine: { type: 'string', enum: ['either', 'both', 'playlists', 'genres'] } } },
    run: async ({ combine, ...sources }) => JSON.stringify(await call('POST', '/api/bridge/action', { action: 'set_sources', patch: { sources, combine } })) },
  { name: 'veto', description: 'Veto a track for tonight: its votes are refunded and guests can no longer vote for, request or line it up.', inputSchema: { type: 'object', properties: { trackId: { type: 'string' } }, required: ['trackId'] },
    run: async ({ trackId }) => JSON.stringify(await call('POST', '/api/bridge/action', { action: 'veto', trackId })) },
];

const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications
  try {
    if (method === 'initialize') {
      out({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'crowd-dj', version: '0.1.0' } } });
    } else if (method === 'ping') {
      out({ jsonrpc: '2.0', id, result: {} });
    } else if (method === 'tools/list') {
      out({ jsonrpc: '2.0', id, result: { tools: TOOLS.map(({ run, ...t }) => t) } });
    } else if (method === 'tools/call') {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return out({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool ${params?.name}` } });
      try {
        out({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: await tool.run(params.arguments || {}) }] } });
      } catch (e) {
        out({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true } });
      }
    } else {
      out({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
  } catch (e) {
    out({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } });
  }
});
