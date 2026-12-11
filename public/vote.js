(function () {
  var esc = Live.esc;
  var S = null; // latest state
  var tab = 'tracks';
  var poolTimer = null;
  var spTimer = null;
  var lastPool = [];
  var lastSp = [];
  var lGenre = null; // genre being lined up
  var lQueue = [];
  var lRes = [];
  var lTimer = null;

  function $(id) { return document.getElementById(id); }

  // ----- tabs -----
  var tabs = document.querySelectorAll('.tabs button');
  for (var i = 0; i < tabs.length; i++) {
    tabs[i].addEventListener('click', function (e) { setTab(e.currentTarget.getAttribute('data-tab')); });
  }
  function setTab(t) {
    tab = t;
    for (var i = 0; i < tabs.length; i++) tabs[i].setAttribute('aria-selected', tabs[i].getAttribute('data-tab') === t ? 'true' : 'false');
    $('p-tracks').classList.toggle('hidden', t !== 'tracks');
    $('p-genre').classList.toggle('hidden', t !== 'genre');
    $('p-chat').classList.toggle('hidden', t !== 'chat');
    $('composer').classList.toggle('hidden', t !== 'chat' || !(S && S.settings.chat));
    if (t === 'chat') window.scrollTo(0, document.body.scrollHeight);
  }

  // ----- rendering -----
  function myVoted(id) { return S && S.me.myVotes.indexOf(id) >= 0; }

  function voteBtn(id, isRequest) {
    if (myVoted(id)) return '<button class="small ghost" disabled>Voted</button>';
    var none = S.me.tokens <= 0 || S.settings.freeze;
    return '<button class="small" data-vote="' + esc(id) + '"' + (isRequest ? ' data-request="1"' : '') + (none ? ' disabled' : '') + '>Vote</button>';
  }

  function render() {
    if (!S) return;
    $('party').textContent = S.settings.partyName || 'Crowd DJ';
    var npt = S.nowPlaying && S.nowPlaying.track;
    $('npText').innerHTML = npt ? '<div style="display:flex;gap:10px;align-items:center">' + (npt.art ? '<img src="' + esc(npt.art) + '" alt="" style="width:48px;height:48px;border-radius:8px;object-fit:cover;flex:none" onerror="this.remove()">' : '') + '<div style="min-width:0"><div class="meta">Now playing</div>' + Live.trackLine(npt) + '</div></div>' : '<div class="meta">Waiting for the first track</div>';
    var g = S.genre;
    $('genreNow').textContent = (g.active ? 'Playing ' + g.active : 'No genre set') + (S.me.myGenre ? ' · your genre vote: ' + S.me.myGenre : '');

    // tokens
    var dots = '';
    for (var i = 0; i < S.me.maxTokens; i++) dots += '<span class="' + (i < S.me.tokens ? '' : 'off') + '"></span>';
    $('dots').innerHTML = dots;
    var next = S.me.nextTokenIn ? ' · next in ' + Math.ceil(S.me.nextTokenIn / 60) + ' min' : '';
    $('tokenText').textContent = 'You have ' + S.me.tokens + ' of ' + S.me.maxTokens + ' votes' + next;
    $('frozen').classList.toggle('hidden', !S.settings.freeze);

    // board
    var b = S.board;
    $('board').innerHTML = b.length ? b.map(function (it) {
      return '<div class="row"><div class="grow">' + Live.trackLine(it.track) + '<div style="margin-top:4px">' + Live.statusTag(it) + ' <span class="meta">' + it.votes + ' vote' + (it.votes === 1 ? '' : 's') + '</span></div></div>' + voteBtn(it.track.id, it.track.requested) + '</div>';
    }).join('') : '<div class="meta">No votes yet. Be the first.</div>';

    $('spotifyBox').classList.toggle('hidden', !S.settings.openSpotify);
    $('reqLeft').textContent = S.me.requestsLeft === null ? '' : S.me.requestsLeft > 0 ? 'You can request ' + S.me.requestsLeft + ' more new song' + (S.me.requestsLeft === 1 ? '' : 's') + ' tonight.' : 'You have used your new requests for tonight. You can still vote for songs already up.';
    renderReacts();
    $('recapLink').classList.toggle('hidden', !S.settings.recap);
    renderPool();
    renderSp();

    // genres
    var rows = g.rows;
    var max = 1;
    for (var k = 0; k < rows.length; k++) if (rows[k].n > max) max = rows[k].n;
    $('genres').innerHTML = rows.map(function (r) {
      var mine = S.me.myGenre === r.genre;
      return '<button class="gbtn' + (mine ? ' mine' : '') + '" data-genre="' + esc(r.genre) + '" aria-pressed="' + mine + '"><div class="row" style="padding:0;border:0"><span class="title">' + esc(r.genre) + (g.active === r.genre ? ' <span class="tag g">Playing</span>' : '') + '</span><span class="num">' + r.pct + '%</span></div><div class="bar' + (mine ? '' : ' dimbar') + '" style="width:' + Math.max(2, (100 * r.n) / max) + '%"></div></button>';
    }).join('') + (S.me.myGenre ? '<button class="ghost small" data-genre="">Remove my genre vote</button>' : '');

    renderLineup();

    // chat
    $('chatOff').classList.toggle('hidden', S.settings.chat);
    $('chat').innerHTML = S.chat.map(function (m) { return '<div class="msg"><b>' + esc(m.name) + '</b> ' + esc(m.text) + '</div>'; }).join('') || '<div class="meta">No messages yet.</div>';
    $('composer').classList.toggle('hidden', tab !== 'chat' || !S.settings.chat);
  }

  var reactSig = '';
  function renderReacts() {
    var list = S.settings.reactions || [];
    $('reacts').classList.toggle('hidden', !list.length);
    var sig = list.join('');
    if (sig === reactSig) return;
    reactSig = sig;
    $('reacts').innerHTML = list.map(function (e) { return '<button type="button" data-react="' + esc(e) + '" aria-label="Send ' + esc(e) + ' to the TV">' + esc(e) + '</button>'; }).join('');
  }

  function renderPool() {
    $('pool').innerHTML = lastPool.length ? lastPool.map(function (t) {
      return '<div class="row"><div class="grow">' + Live.trackLine(t) + '</div>' + voteBtn(t.id) + '</div>';
    }).join('') : '<div class="meta">' + ($('q').value ? 'No matches in the open playlists.' : 'Nothing open for votes right now.') + '</div>';
  }

  function renderSp() {
    if (!lastSp.length) return;
    $('sres').innerHTML = lastSp.map(function (t) {
      var art = t.art ? '<img class="art" alt="" src="' + esc(t.art) + '">' : '<div class="art"></div>';
      return '<div class="row">' + art + '<div class="grow">' + Live.trackLine(t) + (t.inLibrary ? ' <span class="tag g">In DJ\'s library</span>' : ' <span class="tag y">Request</span>') + '</div>' + voteBtn(t.id, true) + '</div>';
    }).join('');
  }

  // ----- line up songs for genres that aren't playing yet -----
  function lineupGenres() {
    return S.settings.enabledGenres.filter(function (x) { return x !== S.genre.active; });
  }

  function renderLineup() {
    var gs = lineupGenres();
    var on = S.settings.suggestions && gs.length > 0;
    $('lineup').classList.toggle('hidden', !on);
    if (!on) return;
    if (!lGenre || gs.indexOf(lGenre) < 0) {
      // default to the genre the guest voted for, else the crowd's leader, else the first
      lGenre = gs.indexOf(S.me.myGenre) >= 0 ? S.me.myGenre : gs.indexOf(S.genre.leader) >= 0 ? S.genre.leader : gs[0];
      lQueue = [];
      loadQueue();
    }
    var q = S.queues || {};
    $('lgenres').innerHTML = gs.map(function (x) {
      var n = q[x] ? q[x].count : 0;
      return '<button data-lgenre="' + esc(x) + '" aria-pressed="' + (x === lGenre) + '">' + esc(x) + (n ? ' · ' + n : '') + '</button>';
    }).join('');
    $('lq').placeholder = S.settings.spotifySearch ? 'Search any song on Spotify for ' + lGenre : 'Search the DJ\'s library for ' + lGenre;
    renderQueue();
  }

  function suggestBtn(id, mine) {
    return mine ? '<button class="small ghost" data-suggest="' + esc(id) + '" data-remove="1" aria-pressed="true">Added ✓</button>' : '<button class="small" data-suggest="' + esc(id) + '">' + (lQueue.some(function (x) { return x.track.id === id; }) ? '+1' : 'Add') + '</button>';
  }

  function renderQueue() {
    $('lqueue').innerHTML = lQueue.length ? '<div class="meta">' + esc(lGenre) + ' list so far</div>' + lQueue.map(function (x) {
      return '<div class="row"><div class="grow">' + Live.trackLine(x.track) + '<div class="meta">' + x.n + ' backing' + (x.mine ? ' · including you' : '') + '</div></div>' + suggestBtn(x.track.id, x.mine) + '</div>';
    }).join('') : '<div class="meta">Nothing lined up for ' + esc(lGenre) + ' yet. Search below to add the first song.</div>';
    if (!lRes.length) return;
    $('lres').innerHTML = lRes.map(function (t) {
      var inQ = null;
      for (var i = 0; i < lQueue.length; i++) if (lQueue[i].track.id === t.id) inQ = lQueue[i];
      var art = t.art ? '<img class="art" alt="" src="' + esc(t.art) + '">' : '<div class="art"></div>';
      return '<div class="row">' + art + '<div class="grow">' + Live.trackLine(t) + (t.inLibrary ? ' <span class="tag g">In DJ\'s library</span>' : ' <span class="tag n">Spotify</span>') + '</div>' + suggestBtn(t.id, inQ && inQ.mine) + '</div>';
    }).join('');
  }

  function loadQueue() {
    if (!lGenre) return;
    var g = lGenre;
    Live.api('GET', '/api/suggest/queue?genre=' + encodeURIComponent(g), undefined, function (j) {
      if (g !== lGenre) return;
      lQueue = j.tracks || [];
      renderQueue();
    });
  }

  function loadPool() {
    Live.api('GET', '/api/pool?q=' + encodeURIComponent($('q').value), undefined, function (j) {
      lastPool = j.tracks || [];
      renderPool();
    });
  }

  // ----- events -----
  document.addEventListener('click', function (e) {
    var el = e.target.closest ? e.target.closest('[data-vote],[data-genre],[data-lgenre],[data-suggest],[data-react]') : null;
    if (!el) return;
    if (el.hasAttribute('data-react')) {
      el.classList.add('pop');
      setTimeout(function () { el.classList.remove('pop'); }, 150);
      if (navigator.vibrate) navigator.vibrate(15);
      Live.api('POST', '/api/react', { emoji: el.getAttribute('data-react') }, function (j) { if (!j.ok) Live.toast(j.error || 'Could not send'); });
    } else if (el.hasAttribute('data-lgenre')) {
      lGenre = el.getAttribute('data-lgenre');
      lQueue = [];
      lRes = [];
      $('lres').classList.add('hidden');
      $('lq').value = '';
      renderLineup();
      loadQueue();
    } else if (el.hasAttribute('data-suggest')) {
      el.disabled = true;
      var rm = !!el.getAttribute('data-remove');
      Live.api('POST', '/api/suggest', { genre: lGenre, trackId: el.getAttribute('data-suggest'), remove: rm }, function (j) {
        if (j.ok) Live.toast(rm ? 'Taken off the ' + lGenre + ' list' : 'Added to the ' + lGenre + ' list');
        else {
          Live.toast(j.error || 'Could not add');
          el.disabled = false;
        }
        loadQueue();
      });
    } else if (el.hasAttribute('data-vote')) {
      el.disabled = true;
      var id = el.getAttribute('data-vote');
      var url = el.getAttribute('data-request') ? '/api/request' : '/api/vote';
      Live.api('POST', url, { trackId: id }, function (j) {
        Live.toast(j.ok ? 'Vote counted' : j.error || 'Could not vote');
        if (!j.ok) el.disabled = false;
      });
    } else {
      Live.api('POST', '/api/genre', { genre: el.getAttribute('data-genre') || null }, function (j) {
        if (!j.ok) Live.toast(j.error);
      });
    }
  });

  $('q').addEventListener('input', function () { clearTimeout(poolTimer); poolTimer = setTimeout(loadPool, 250); });
  $('sq').addEventListener('input', function () {
    clearTimeout(spTimer);
    var q = $('sq').value;
    spTimer = setTimeout(function () {
      if (q.length < 2) return;
      $('sres').innerHTML = '<div class="meta">Searching…</div>';
      Live.api('GET', '/api/spotify/search?q=' + encodeURIComponent(q), undefined, function (j) {
        lastSp = j.tracks || [];
        if (!lastSp.length) $('sres').innerHTML = '<div class="meta">' + esc(j.error || 'No results') + '</div>';
        else renderSp();
      });
    }, 400);
  });

  $('lq').addEventListener('input', function () {
    clearTimeout(lTimer);
    var q = $('lq').value;
    lTimer = setTimeout(function () {
      if (q.length < 2) {
        lRes = [];
        $('lres').classList.add('hidden');
        return;
      }
      $('lres').classList.remove('hidden');
      $('lres').innerHTML = '<div class="meta">Searching…</div>';
      Live.api('GET', '/api/suggest/search?q=' + encodeURIComponent(q), undefined, function (j) {
        lRes = j.tracks || [];
        if (!lRes.length) $('lres').innerHTML = '<div class="meta">' + esc(j.error || 'No results') + '</div>';
        else renderQueue();
      });
    }, 400);
  });

  $('composer').addEventListener('submit', function (e) {
    e.preventDefault();
    var text = $('msg').value;
    if (!text.trim()) return;
    Live.api('POST', '/api/chat', { text: text }, function (j) {
      if (j.ok) $('msg').value = '';
      else Live.toast(j.error);
    });
  });

  $('nameForm').addEventListener('submit', function () {
    Live.api('POST', '/api/name', { name: $('nameIn').value }, function () {});
  });

  var first = true;
  Live.connect('vote', function (data) {
    var poolChanged = !S || S.poolSize !== data.poolSize || (S.genre.active !== data.genre.active);
    var qChanged = S && lGenre && JSON.stringify((S.queues || {})[lGenre] || null) !== JSON.stringify((data.queues || {})[lGenre] || null);
    S = data;
    if (qChanged) loadQueue();
    render();
    if (poolChanged) loadPool();
    if (first) {
      first = false;
      if (!S.me.name && $('nameDlg').showModal) $('nameDlg').showModal();
    }
  }, function (ok) { if (!ok && !S) $('npText').innerHTML = '<div class="meta">Reconnecting…</div>'; });
})();
