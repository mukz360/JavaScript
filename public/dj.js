(function () {
  var esc = Live.esc;
  var S = null;
  var conn = null;
  var plSig = '';
  var settingsDrawn = false;
  function $(id) { return document.getElementById(id); }
  function post(url, body, okMsg, cb) {
    Live.api('POST', url, body, function (j) {
      if (j.auth) return showLogin();
      if (j.ok === false) Live.toast(j.error || 'Failed');
      else if (okMsg) Live.toast(okMsg);
      if (cb) cb(j);
    });
  }

  // ----- login -----
  function showLogin() {
    if (conn) conn.close();
    $('app').classList.add('hidden');
    $('login').classList.remove('hidden');
  }
  function start() {
    $('login').classList.add('hidden');
    $('app').classList.remove('hidden');
    conn = Live.connect('dj', function (d) { S = d; render(); }, function (ok) { if (!ok && !S) showLogin(); });
  }
  $('login').addEventListener('submit', function (e) {
    e.preventDefault();
    Live.api('POST', '/api/dj/login', { pin: $('pin').value }, function (j) {
      if (j.ok) start(); else Live.toast(j.error || 'Wrong PIN');
    });
  });
  Live.api('GET', '/api/dj/library?q=zzzz-check', undefined, function (j) { if (!j.auth) start(); });
  if (location.hash === '#spotify-ok') { Live.toast('Spotify connected, playlists loaded'); history.replaceState(null, '', '/dj'); }
  if (location.hash === '#spotify-error') { Live.toast('Spotify login failed, see terminal'); history.replaceState(null, '', '/dj'); }

  // ----- render -----
  function pct(p) { return (p >= 0 ? '+' : '') + (p * 100).toFixed(1) + '%'; }

  function render() {
    var d = S.dj;
    $('party').textContent = d.settings.partyName || 'DJ console';
    $('kTarget').textContent = S.startedAt ? Math.round(S.target) : '–';
    $('kProg').textContent = S.startedAt ? Math.round(Math.min(1, S.setFraction) * 100) + '%' : 'not started';
    $('kProgLabel').textContent = 'of ' + d.settings.curve.lengthMin / 60 + ' hour set';
    $('kPool').textContent = S.poolSize;
    $('kPhones').textContent = d.devices;
    var en = S.energy || { score: 0 };
    $('kEnergy').textContent = en.score + (en.trend === 'up' ? ' ↑' : en.trend === 'down' ? ' ↓' : '') + (en.top ? ' ' + en.top : '');
    $('kEnergyLabel').textContent = 'crowd energy · ' + en.perMin + ' taps/min';
    $('kEnergyBar').style.width = en.score + '%';
    renderHints();
    renderFair();
    $('startSet').textContent = S.startedAt ? 'Restart set clock' : 'Start set clock';

    $('decks').innerHTML = S.decks.map(function (dk) {
      var t = dk.track;
      var art = t && t.art ? '<img src="' + esc(t.art) + '" alt="" onerror="this.remove()">' : '♪';
      return '<div class="' + (dk.live ? 'live' : '') + '"><div class="art">' + art + '</div><div class="grow">' +
        '<div class="meta">Deck ' + dk.n + (dk.live ? ' <span class="tag g">Live</span>' : '') + '</div>' +
        (t ? Live.trackLine(t) : '<div class="meta">Empty</div>') +
        '<div class="acts" style="margin-top:4px">' + (t && !dk.live ? '<button class="small" data-deck-live="' + dk.n + '">Live now</button> ' : '') +
        (t ? '<button class="small ghost" data-deck-clear="' + dk.n + '">Clear</button>' : '') + '</div></div></div>';
    }).join('');
    var liveDk = null, idleDk = null;
    S.decks.forEach(function (dk) { if (dk.live) liveDk = dk; else idleDk = dk; });
    var started = !!liveDk;
    $('xfade').textContent = started ? 'Crossfaded ⇄' : 'Start decks';
    $('xfadeBar').firstChild.textContent = $('xfade').textContent;
    $('xfadeHint').innerHTML = started
      ? (idleDk && idleDk.track ? 'Tap after mixing into <b>' + esc(idleDk.track.title) + '</b>. Deck ' + liveDk.n + ' then gets the next pick; change it with D' + liveDk.n + ' if you load something else.' : 'Load the next track on deck ' + (liveDk.n === 1 ? 2 : 1) + ' with its D button.')
      : (S.nowPlaying ? 'Puts what is playing on Deck 1 and the next pick on Deck 2.' : 'Press D1 on the first track, then Start decks.');
    var feed = d.deckFeed || {};
    $('deckFeed').innerHTML = feed.lastAt && Date.now() - feed.lastAt < 30000 ? '<span class="tag g">rkbx_link connected</span> Decks update by themselves.' :
      feed.error ? '<span class="tag r">Deck feed off</span> ' + esc(feed.error) :
      feed.listening ? '<span class="tag n">Waiting for rkbx_link</span> on UDP port ' + feed.port + '. Or use the D1 / D2 buttons on any track.' :
      'Use the D1 / D2 buttons on any track to show it on the TV.';

    if (S.nowPlaying) {
      var np = S.nowPlaying;
      $('np').innerHTML = Live.trackLine(np.track) + '<div class="why">Playing at ' + (np.playBpm ? Math.round(np.playBpm * 10) / 10 + ' BPM' : 'unknown BPM') + (np.playKey ? ' · ' + esc(np.playKey) : '') + '</div>';
    }
    if (S.upNext) {
      $('next').innerHTML = '<div class="row"><div class="grow">' + Live.trackLine(S.upNext.track) + '<div class="why">' + (S.upNext.locked ? 'Locked by you, shown on the TV as Up next' : 'Suggested; lock it to confirm') + '</div></div><div class="nowrap">' +
        (S.upNext.locked ? '<button class="small ghost" data-unlock="1">Unlock</button> ' : '<button class="small ghost" data-lock="' + esc(S.upNext.track.id) + '">Lock</button> ') +
        '<button class="small" data-play="' + esc(S.upNext.track.id) + '">Playing now</button></div></div>';
    } else $('next').innerHTML = '<div class="meta">Nothing mixable yet. Check the pool and playlists.</div>';

    $('recs').innerHTML = S.recs.length ? S.recs.slice(0, 10).map(function (r, i) {
      var tag = r.mixable ? (r.reasons.indexOf('genre change') === 0 ? '<span class="tag y">Genre change</span>' : '<span class="tag g">Mixes</span>') : r.pace ? '<span class="tag n">Later in the night</span>' : r.track.bpm ? '<span class="tag r">Clashes now</span>' : '';
      if (r.needsConfirm) tag += ' <span class="tag y">Check BPM/key</span>';
      return '<div class="rec"><div class="row" style="padding:0;border:0"><div class="grow">' + Live.trackLine(r.track) + '</div><div class="nowrap num"><b>' + Math.round(r.votes * 10) / 10 + '</b> <span class="meta">votes</span></div></div>' +
        '<div class="why">' + tag + ' ' + esc(r.reasons) + '</div>' +
        '<div class="acts"><button class="small ghost" data-veto="' + esc(r.track.id) + '" aria-label="Veto ' + esc(r.track.title) + '">Veto</button><button class="small ghost" data-deck="1" data-id="' + esc(r.track.id) + '">D1</button><button class="small ghost" data-deck="2" data-id="' + esc(r.track.id) + '">D2</button><button class="small ghost" data-lock="' + esc(r.track.id) + '">Lock as next</button><button class="small" data-play="' + esc(r.track.id) + '">Playing now</button></div></div>';
    }).join('') : '<div class="meta">The pool is empty. Tick playlists below or turn on a source.</div>';

    $('board').innerHTML = S.board.length ? S.board.map(function (it) {
      var extra = it.bridge ? '<div class="why">Play <b>' + esc(it.bridge.title) + '</b> (' + esc(Live.keyTag(it.bridge)) + ') first to reach it</div>' : '';
      return '<div class="row"><div class="grow">' + Live.trackLine(it.track) + extra + '</div><div class="nowrap">' + Live.statusTag(it) + ' <b>' + it.votes + '</b> <button class="small ghost" data-veto="' + esc(it.track.id) + '" aria-label="Veto ' + esc(it.track.title) + '">Veto</button></div></div>';
    }).join('') : '<div class="meta">No votes yet.</div>';

    $('history').innerHTML = S.history.length ? S.history.slice().reverse().map(function (h) { return h.track ? esc(h.track.title) + ' – ' + esc(h.track.artist) : ''; }).join('<br>') : 'Nothing played yet.';

    // genre, with what the crowd has lined up for each
    var Q = S.queues || {};
    function queueLine(genre) {
      var q = Q[genre];
      if (!q || genre === S.genre.active) return '';
      return '<div class="why" style="padding:0 0 8px">' + q.count + ' lined up: ' + q.top.map(function (x) {
        return esc(x.track.title) + ' (' + x.n + ') <button class="small ghost" style="min-height:24px;padding:0 6px" data-dropq="' + esc(genre) + '" data-id="' + esc(x.track.id) + '" aria-label="Remove ' + esc(x.track.title) + ' from the ' + esc(genre) + ' list">×</button>';
      }).join(' · ') + (q.count > q.top.length ? ' · +' + (q.count - q.top.length) + ' more' : '') + '</div>';
    }
    var g = S.genre;
    var rule = d.genreRule;
    $('genreCard').classList.toggle('ready', g.ready);
    $('genreInfo').innerHTML = (g.active ? 'Playing <b>' + esc(g.active) + '</b>. ' : 'No active genre. ') + g.total + ' phone' + (g.total === 1 ? '' : 's') + ' voting.' +
      (g.leader ? ' Leader held ' + Math.floor(g.heldMin) + ' min, lead ' + g.leadPts + ' pts' : '') +
      (g.sinceSwitchMin !== null ? ', last switch ' + Math.floor(g.sinceSwitchMin) + ' min ago' : '') + '.' +
      '<br>Ready when a genre leads by ' + rule.leadPts + '+ pts for ' + rule.holdMin + ' min, ' + rule.gapMin + ' min after the last switch.';
    var gm = 1;
    for (var k = 0; k < g.rows.length; k++) if (g.rows[k].n > gm) gm = g.rows[k].n;
    $('genreRows').innerHTML = g.rows.map(function (r) {
      var isReady = g.ready && r.genre === g.leader;
      return '<div class="row"><div class="grow"><span class="title">' + esc(r.genre) + '</span> ' + (r.genre === g.active ? '<span class="tag g">Playing</span>' : '') + (isReady ? '<span class="tag g">Ready to switch</span>' : '') +
        '<div class="bar' + (isReady ? '' : ' dimbar') + '" style="width:' + Math.max(2, (100 * r.n) / gm) + '%"></div></div><span class="num nowrap">' + r.pct + '%</span>' +
        (r.genre === g.active ? '' : '<button class="small ' + (isReady ? '' : 'ghost') + '" data-switch="' + esc(r.genre) + '">Switch</button>') + '</div>' + queueLine(r.genre);
    }).join('') + (g.active ? '<button class="small ghost" data-switch="" style="margin-top:8px">Clear active genre</button>' : '');

    // sources
    var s = d.settings;
    $('sPl').checked = s.sources.playlists;
    $('sGn').checked = s.sources.genres;
    $('sOpen').checked = s.sources.openSpotify;
    $('sFollow').checked = s.followGenre;
    $('sFreeze').checked = s.freeze;
    $('sSuggest').checked = s.suggestions.enabled;
    var cb = document.querySelectorAll('[data-combine]');
    for (var c = 0; c < cb.length; c++) cb[c].setAttribute('aria-pressed', cb[c].getAttribute('data-combine') === s.combine ? 'true' : 'false');

    // chat
    var box = $('chat');
    var atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 20;
    box.innerHTML = S.chat.length ? S.chat.map(function (m) {
      return '<div class="row"><div class="grow" style="' + (m.hidden ? 'opacity:.4;text-decoration:line-through' : '') + '"><b style="color:var(--warn)">' + esc(m.name) + '</b> ' + esc(m.text) + '</div>' +
        (m.hidden ? '' : '<button class="small ghost" data-hide="' + esc(m.id) + '">Hide</button><button class="small ghost" data-mute="' + esc(m.deviceId) + '">Mute</button>') + '</div>';
    }).join('') : '<div class="meta">No messages.</div>';
    if (atBottom) box.scrollTop = box.scrollHeight;

    // library status
    $('spStatus').textContent = d.spotify.connected ? 'Connected. ' + d.library.spotify + ' Spotify tracks loaded from your playlists.' : d.spotify.hasClientId ? 'Not connected. Open this console on the Mac itself (http://127.0.0.1) to connect.' : 'Add your Spotify Client ID in Settings first. Redirect URI to register: ' + d.spotify.redirectUri;
    $('spConnect').classList.toggle('hidden', d.spotify.connected || !d.spotify.hasClientId);
    $('spSync').classList.toggle('hidden', !d.spotify.connected);
    $('spOff').classList.toggle('hidden', !d.spotify.connected);
    $('rbStatus').textContent = d.library.rekordbox + ' Rekordbox tracks' + (d.library.importedAt ? ', last import ' + new Date(d.library.importedAt).toLocaleString('en-GB') : '') + '.';
    $('bpmStatus').textContent = d.library.spotifyNoBpm + ' Spotify tracks have no BPM yet. Rekordbox matches fill most; GetSongBPM estimates the rest; or edit by hand below.';

    renderPlaylists();
    if (!settingsDrawn) drawSettings();
  }

  function renderHints() {
    var H = S.hints;
    if (!H) return;
    $('hintFrom').innerHTML = H.from ? 'Out of <b>' + esc(H.from.track.title) + '</b>' + (H.from.bpm ? ' at ' + Math.round(H.from.bpm * 10) / 10 + ' BPM' : '') + (H.from.key ? ' in ' + esc(H.from.key) : '') + '. Top voted songs, best mix first (key 60, tempo 40).' : 'Nothing playing yet. Once a deck is live, the top voted songs are ranked by how well they mix out of it.';
    $('safeKeys').innerHTML = H.safeKeys.length ? 'Safe keys now: ' + H.safeKeys.map(function (k) { return '<span class="tag n" title="' + esc(k.move) + '">' + esc(k.key) + '</span>'; }).join(' ') : '';
    $('hints').innerHTML = H.rows.length ? H.rows.map(function (r) {
      var col = r.score === null ? 'n' : !r.ok ? 'r' : r.score >= 75 ? 'g' : 'y';
      var label = r.score === null ? '–' : r.score;
      return '<div class="rec"><div class="row" style="padding:0;border:0"><span class="tag ' + col + ' num" style="min-width:44px;text-align:center;font-size:15px" title="Mix score out of 100">' + label + '</span><div class="grow">' + Live.trackLine(r.track) + '</div><div class="nowrap num"><b>' + r.votes + '</b> <span class="meta">votes</span></div></div>' +
        '<div class="why">' + (r.ok ? '' : r.cooldown ? '' : '<span class="tag r">Needs a bridge or wait</span> ') + esc(r.hint) + '</div>' +
        '<div class="acts"><button class="small ghost" data-deck="1" data-id="' + esc(r.track.id) + '">D1</button><button class="small ghost" data-deck="2" data-id="' + esc(r.track.id) + '">D2</button><button class="small ghost" data-lock="' + esc(r.track.id) + '">Lock as next</button><button class="small ghost" data-veto="' + esc(r.track.id) + '">Veto</button></div></div>';
    }).join('') : '<div class="meta">No votes yet.</div>';
  }

  function renderFair() {
    var s = S.dj.settings;
    if (document.activeElement !== $('fpCap')) $('fpCap').value = s.fairPlay.requestCap;
    if (document.activeElement !== $('fpCool')) $('fpCool').value = s.fairPlay.artistCooldownMin;
    $('sReact').checked = s.reactions.enabled;
    $('rcShow').checked = s.recap.showGuests;
    $('vetoed').innerHTML = S.vetoed && S.vetoed.length ? S.vetoed.map(function (v) {
      return '<div class="row"><div class="grow">' + Live.trackLine(v.track) + '</div><button class="small ghost" data-unveto="' + esc(v.track.id) + '">Undo</button></div>';
    }).join('') : '<div class="meta">Nothing vetoed. Use Veto on any track.</div>';
    if (window.DjMidi) window.DjMidi.feed(S.dj.midiFeed || {}, S.dj.settings.midi);
    $('rcPlaylist').disabled = !S.dj.spotify.connected;
    $('rcStatus').innerHTML = !S.dj.spotify.connected ? 'Connect Spotify under Library and sources to make the playlist.' : !S.dj.spotifyPlaylists ? 'Reconnect Spotify once (Library and sources, Disconnect then Connect) so the app may create playlists.' : (S.dj.recapPlaylist ? 'Saved: <a href="' + esc(S.dj.recapPlaylist.url) + '" target="_blank" rel="noopener">' + esc(S.dj.recapPlaylist.name) + '</a> (' + S.dj.recapPlaylist.count + ' songs' + (S.dj.recapPlaylist.missing.length ? ', ' + S.dj.recapPlaylist.missing.length + ' not found on Spotify' : '') + '). Making it again creates a fresh copy.' : 'Ready. Uses every song played tonight, in order.');
  }

  function renderPlaylists() {
    var d = S.dj;
    var sig = JSON.stringify(d.playlists) + d.settings.genreShortlist.join();
    if (sig === plSig) return;
    plSig = sig;
    var opts = function (sel) {
      return '<option value="">No genre</option>' + d.settings.genreShortlist.map(function (g) { return '<option' + (g === sel ? ' selected' : '') + '>' + esc(g) + '</option>'; }).join('');
    };
    $('plRows').innerHTML = d.playlists.length ? d.playlists.map(function (p) {
      return '<tr><td><input type="checkbox" data-plv="' + esc(p.id) + '"' + (p.votable ? ' checked' : '') + ' aria-label="Votable"></td><td>' + esc(p.name) + (p.folder ? '<div class="why">' + esc(p.folder) + '</div>' : '') + '</td><td>' + (p.source === 'spotify' ? 'Spotify' : 'Rekordbox') + '</td><td class="num">' + p.count + '</td><td><select data-plg="' + esc(p.id) + '" aria-label="Genre">' + opts(p.genre) + '</select></td></tr>';
    }).join('') : '<tr><td colspan="5" class="meta">No playlists yet. Connect Spotify or import Rekordbox under Library and sources.</td></tr>';
  }

  // ----- settings form -----
  function field(label, name, val, type, extra) {
    return '<label>' + label + '<input name="' + name + '" type="' + (type || 'text') + '" value="' + esc(val) + '"' + (extra || '') + '></label>';
  }
  function drawSettings() {
    settingsDrawn = true;
    var s = S.dj.settings;
    var genreChecks = S.dj.allGenres.map(function (g) {
      return '<label style="display:flex;gap:8px;align-items:center;color:var(--ink)"><input type="checkbox" name="g:' + esc(g) + '"' + (s.enabledGenres.indexOf(g) >= 0 ? ' checked' : '') + '> ' + esc(g) + '</label>';
    }).join('');
    $('settingsForm').innerHTML =
      '<fieldset><legend>Party</legend>' + field('Name on screens', 'partyName', s.partyName) + field('Wi‑Fi name (for the join QR)', 'wifi.ssid', s.wifi.ssid) + field('Wi‑Fi password', 'wifi.password', s.wifi.password, 'password') + field('Vote address override (blank = auto)', 'publicUrl', s.publicUrl) + '</fieldset>' +
      '<fieldset><legend>Tempo curve</legend><label>Set length<select name="curve.lengthMin"><option value="120"' + (s.curve.lengthMin == 120 ? ' selected' : '') + '>2 hours</option><option value="180"' + (s.curve.lengthMin == 180 ? ' selected' : '') + '>3 hours</option></select></label>' +
      field('Start BPM', 'curve.startBpm', s.curve.startBpm, 'number') + field('Peak BPM', 'curve.peakBpm', s.curve.peakBpm, 'number') + field('Final BPM', 'curve.endBpm', s.curve.endBpm, 'number') + '</fieldset>' +
      '<fieldset><legend>Mixing</legend>' + field('Max pitch change %', 'mixing.maxPitchPct', s.mixing.maxPitchPct, 'number', ' step="0.5"') + field('Max BPM ahead of the curve', 'mixing.maxAheadBpm', s.mixing.maxAheadBpm, 'number') + field('Max BPM behind the curve', 'mixing.maxBehindBpm', s.mixing.maxBehindBpm, 'number') +
      '<label style="display:flex;gap:8px;align-items:center;color:var(--ink);margin-top:10px"><input type="checkbox" name="mixing.keyLock"' + (s.mixing.keyLock ? ' checked' : '') + '> Key lock (Master Tempo) on</label>' +
      field('Vote weight', 'weights.votes', s.weights.votes, 'number', ' step="0.05"') + field('Key weight', 'weights.key', s.weights.key, 'number', ' step="0.05"') + field('Tempo weight', 'weights.tempo', s.weights.tempo, 'number', ' step="0.05"') + '</fieldset>' +
      '<fieldset><legend>Votes</legend>' + field('Votes per phone', 'voting.maxTokens', s.voting.maxTokens, 'number') + field('Minutes to regain a vote', 'voting.regenMin', s.voting.regenMin, 'number') + field('Vote half life (min)', 'voting.halfLifeMin', s.voting.halfLifeMin, 'number') + '</fieldset>' +
      '<fieldset><legend>Genres tonight</legend>' + genreChecks + field('Lead needed (pts)', 'genreRule.leadPts', s.genreRule.leadPts, 'number') + field('Held for (min)', 'genreRule.holdMin', s.genreRule.holdMin, 'number') + field('Gap between switches (min)', 'genreRule.gapMin', s.genreRule.gapMin, 'number') +
      '<label style="display:flex;gap:8px;align-items:center;color:var(--ink);margin-top:10px"><input type="checkbox" name="genreRule.resetOnSwitch"' + (s.genreRule.resetOnSwitch ? ' checked' : '') + '> Reset genre votes after a switch</label></fieldset>' +
      '<fieldset><legend>Chat</legend><label style="display:flex;gap:8px;align-items:center;color:var(--ink)"><input type="checkbox" name="chat.enabled"' + (s.chat.enabled ? ' checked' : '') + '> Chat on</label>' + field('Delay before the TV shows it (s)', 'chat.delaySec', s.chat.delaySec, 'number') + field('Blocked words (comma separated)', 'chat.banned', s.chat.banned.join(', ')) + '</fieldset>' +
      '<fieldset><legend>Keys and access</legend>' + field('Console PIN', 'pin', s.pin, 'text', ' inputmode="numeric"') + field('Spotify Client ID', 'spotifyClientId', s.spotifyClientId) + field('GetSongBPM API key (optional)', 'getSongBpmKey', s.getSongBpmKey) +
      '<p class="why">Bridge token for bridge/ and mcp/: <code>' + esc(s.bridgeToken) + '</code></p></fieldset>';
  }
  function readSettings() {
    var f = $('settingsForm');
    var out = { wifi: {}, curve: {}, mixing: {}, weights: {}, voting: {}, genreRule: {}, chat: {} };
    var els = f.querySelectorAll('input,select');
    var enabled = [];
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var n = el.name;
      if (n.indexOf('g:') === 0) { if (el.checked) enabled.push(n.slice(2)); continue; }
      var v = el.type === 'checkbox' ? el.checked : el.type === 'number' || el.tagName === 'SELECT' && n === 'curve.lengthMin' ? Number(el.value) : el.value;
      if (n === 'chat.banned') v = el.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean);
      var parts = n.split('.');
      if (parts.length === 2) out[parts[0]][parts[1]] = v; else out[n] = v;
    }
    out.enabledGenres = enabled;
    return out;
  }

  // ----- events -----
  document.addEventListener('click', function (e) {
    var el = e.target.closest('button,[data-combine]');
    if (!el) return;
    if (el.hasAttribute('data-veto')) post('/api/dj/veto', { trackId: el.getAttribute('data-veto') }, null, function (r) { if (r.ok) Live.toast('Vetoed' + (r.refunded ? ', ' + r.refunded + ' vote' + (r.refunded === 1 ? '' : 's') + ' refunded' : '')); });
    else if (el.hasAttribute('data-unveto')) post('/api/dj/veto', { trackId: el.getAttribute('data-unveto'), undo: true }, 'Back in play');
    else if (el.id === 'rcPlaylist') { el.disabled = true; Live.toast('Finding tonight\'s songs on Spotify…'); post('/api/dj/recap/playlist', {}, null, function (r) { el.disabled = false; if (r.ok) Live.toast('Playlist saved: ' + r.count + ' songs'); }); }
    else if (el.hasAttribute('data-play')) post('/api/dj/playing', { trackId: el.getAttribute('data-play') }, 'Now playing updated');
    else if (el.hasAttribute('data-deck')) post('/api/dj/deck', { n: Number(el.getAttribute('data-deck')), trackId: el.getAttribute('data-id') }, 'Loaded on deck ' + el.getAttribute('data-deck'));
    else if (el.id === 'xfade' || el.hasAttribute('data-xfade')) post('/api/dj/crossfade', {}, null, function (r) { if (r.ok) Live.toast(r.loaded ? 'Deck ' + r.live + ' live. Next up: ' + r.loaded : 'Deck ' + r.live + ' live'); });
    else if (el.hasAttribute('data-deck-live')) post('/api/dj/deck', { n: Number(el.getAttribute('data-deck-live')), live: true }, 'Deck ' + el.getAttribute('data-deck-live') + ' is live');
    else if (el.hasAttribute('data-deck-clear')) post('/api/dj/deck', { n: Number(el.getAttribute('data-deck-clear')), clear: true });
    else if (el.hasAttribute('data-lock')) post('/api/dj/next', { trackId: el.getAttribute('data-lock') }, 'Locked as up next');
    else if (el.hasAttribute('data-unlock')) post('/api/dj/next', { trackId: null });
    else if (el.hasAttribute('data-switch')) post('/api/dj/genre', { genre: el.getAttribute('data-switch') || null }, el.getAttribute('data-switch') ? 'Switched to ' + el.getAttribute('data-switch') : 'Genre cleared');
    else if (el.hasAttribute('data-dropq')) post('/api/dj/suggestion/drop', { genre: el.getAttribute('data-dropq'), trackId: el.getAttribute('data-id') }, 'Removed from the list');
    else if (el.hasAttribute('data-hide')) post('/api/dj/chat/hide', { id: el.getAttribute('data-hide') });
    else if (el.hasAttribute('data-mute')) post('/api/dj/mute', { deviceId: el.getAttribute('data-mute') }, 'Muted that phone');
    else if (el.hasAttribute('data-combine')) post('/api/dj/settings', { combine: el.getAttribute('data-combine') });
    else if (el.hasAttribute('data-save')) {
      var id = el.getAttribute('data-save');
      var row = el.closest('tr');
      post('/api/dj/track', { id: id, bpm: row.querySelector('[data-bpm]').value, key: row.querySelector('[data-key]').value }, 'Saved', searchLib);
    } else if (el.hasAttribute('data-tab')) {
      var t = el.getAttribute('data-tab');
      var tabs = document.querySelectorAll('[data-tab]');
      for (var i = 0; i < tabs.length; i++) tabs[i].setAttribute('aria-selected', tabs[i] === el ? 'true' : 'false');
      ['playlists', 'library', 'settings'].forEach(function (x) { $('t-' + x).classList.toggle('hidden', x !== t); });
      if (t === 'library') searchLib();
    }
  });
  document.addEventListener('change', function (e) {
    var el = e.target;
    if (el.hasAttribute('data-src')) { var p = { sources: {} }; p.sources[el.getAttribute('data-src')] = el.checked; post('/api/dj/settings', p); }
    else if (el.id === 'fpCap') post('/api/dj/settings', { fairPlay: { requestCap: Number(el.value) } }, 'Request cap saved');
    else if (el.id === 'fpCool') post('/api/dj/settings', { fairPlay: { artistCooldownMin: Number(el.value) } }, 'Artist rest saved');
    else if (el.id === 'sReact') post('/api/dj/settings', { reactions: { enabled: el.checked } }, el.checked ? 'Reactions on' : 'Reactions off');
    else if (el.id === 'rcShow') post('/api/dj/settings', { recap: { showGuests: el.checked } }, el.checked ? 'Recap is on the TV and phones' : 'Recap hidden');
    else if (el.id === 'sFollow') post('/api/dj/settings', { followGenre: el.checked });
    else if (el.id === 'sSuggest') post('/api/dj/settings', { suggestions: { enabled: el.checked } }, el.checked ? 'Guests can line up songs' : 'Lining up songs is off');
    else if (el.id === 'sFreeze') post('/api/dj/settings', { freeze: el.checked }, el.checked ? 'Track votes frozen' : 'Track votes open');
    else if (el.hasAttribute('data-plv')) post('/api/dj/playlist', { id: el.getAttribute('data-plv'), votable: el.checked });
    else if (el.hasAttribute('data-plg')) post('/api/dj/playlist', { id: el.getAttribute('data-plg'), genre: el.value || null });
    else if (el.id === 'rbFile' && el.files[0]) {
      Live.toast('Importing…');
      var reader = new FileReader();
      reader.onload = function () { post('/api/dj/import/rekordbox-xml', reader.result, null, function (j) { if (j.ok) Live.toast('Imported ' + j.tracks + ' tracks, ' + j.playlists + ' playlists'); }); };
      reader.readAsText(el.files[0]);
    }
  });
  $('startSet').addEventListener('click', function () { post('/api/dj/start', {}, 'Set clock started'); });
  $('saveSettings').addEventListener('click', function () { post('/api/dj/settings', readSettings(), 'Settings saved', function () { settingsDrawn = false; }); });
  $('resetNight').addEventListener('click', function () {
    var b = $('resetNight');
    if (b.getAttribute('data-armed')) { b.removeAttribute('data-armed'); b.textContent = 'Reset the night (votes, chat, history)'; post('/api/dj/reset', {}, 'Night reset'); }
    else { b.setAttribute('data-armed', '1'); b.textContent = 'Tap again to confirm reset'; }
  });
  $('logout').addEventListener('click', function () { post('/api/dj/logout', {}, null, showLogin); });
  $('spSync').addEventListener('click', function () { Live.toast('Loading playlists…'); post('/api/dj/spotify/sync', {}, null, function (j) { if (j.ok) Live.toast('Loaded ' + j.playlists + ' playlists, ' + j.tracks + ' tracks'); }); });
  $('spOff').addEventListener('click', function () { post('/api/dj/spotify/disconnect', {}, 'Spotify disconnected'); });
  $('lookup').addEventListener('click', function () { Live.toast('Looking up, this takes a moment…'); post('/api/dj/lookup-missing', {}, null, function (j) { if (j.ok) Live.toast('Found ' + j.found + ' of ' + j.checked); }); });

  var libTimer = null;
  $('libQ').addEventListener('input', function () { clearTimeout(libTimer); libTimer = setTimeout(searchLib, 250); });
  function searchLib() {
    Live.api('GET', '/api/dj/library?q=' + encodeURIComponent($('libQ').value), undefined, function (j) {
      $('libRows').innerHTML = (j.tracks || []).map(function (t) {
        return '<tr><td>' + Live.trackLine(t) + (t.inPool ? ' <span class="tag g">Open for votes</span>' : '') + '</td>' +
          '<td><input data-bpm value="' + esc(t.bpm || '') + '" style="width:90px" inputmode="decimal" aria-label="BPM"></td>' +
          '<td><input data-key value="' + esc(t.key || '') + '" style="width:80px" aria-label="Key"></td>' +
          '<td>' + (t.source === 'spotify' ? 'Spotify' : 'Rekordbox') + (t.estimated ? ' <span class="tag y">est.</span>' : '') + '</td>' +
          '<td class="nowrap"><button class="small ghost" data-save="' + esc(t.id) + '">Save</button> <button class="small ghost" data-deck="1" data-id="' + esc(t.id) + '">D1</button> <button class="small ghost" data-deck="2" data-id="' + esc(t.id) + '">D2</button> <button class="small" data-play="' + esc(t.id) + '">Playing now</button></td></tr>';
      }).join('') || '<tr><td colspan="5" class="meta">No tracks match.</td></tr>';
    });
  }
})();
