/* DJ console: read the DDJ-FLX4 over Web MIDI and pass LOAD, PLAY and fader moves to the server.
   Rekordbox keeps control of the controller; macOS lets more than one app listen to it.
   Web MIDI needs Chrome or Edge, and this page opened on the Mac itself (http://127.0.0.1). */
var DjMidi = (function () {
  function $(id) { return document.getElementById(id); }
  if (!$('midiConnect')) return null;
  var access = null;
  var input = null;
  var queue = [];
  var timer = null;
  var feed = {};
  var settings = { enabled: true };
  var lastMsgAt = 0;
  var lastNames = [];
  // Only what the server uses: LOAD (0x96), PLAY (0x90/0x91 note 0x0B), channel faders (0xB0/0xB1 CC 0x13), crossfader (0xB6 CC 0x1F)
  function wanted(s, d1) {
    if (s === 0x96) return d1 === 0x46 || d1 === 0x47;
    if (s === 0x90 || s === 0x91) return d1 === 0x0b;
    if (s === 0xb0 || s === 0xb1) return d1 === 0x13;
    if (s === 0xb6) return d1 === 0x1f;
    return false;
  }
  function flush() {
    timer = null;
    if (!queue.length) return;
    var msgs = queue;
    queue = [];
    Live.api('POST', '/api/dj/midi', { msgs: msgs }, function () {});
  }
  function onMsg(e) {
    var d = e.data;
    if (!d || d.length < 3 || !wanted(d[0], d[1])) return;
    lastMsgAt = Date.now();
    // Faders send a stream: keep only the newest value per control in each batch
    if (d[0] >= 0xb0) {
      for (var i = queue.length - 1; i >= 0; i--) if (queue[i][0] === d[0] && queue[i][1] === d[1]) queue.splice(i, 1);
    }
    queue.push([d[0], d[1], d[2]]);
    if (!timer) timer = setTimeout(flush, 80);
  }
  function pick() {
    if (!access) return;
    var found = null;
    var names = [];
    access.inputs.forEach(function (i) {
      names.push(i.name);
      if (!found && /FLX4/i.test(i.name)) found = i;
    });
    if (input && input !== found) input.onmidimessage = null;
    input = found;
    lastNames = names;
    if (input) input.onmidimessage = onMsg;
    render(names);
  }
  function render(names) {
    names = names || lastNames;
    var el = $('midiStatus');
    var btn = $('midiConnect');
    if (!navigator.requestMIDIAccess) {
      btn.classList.add('hidden');
      el.innerHTML = 'Controller: this browser has no Web MIDI. Open the console in Chrome or Edge on the Mac, or run <code>bridge/flx4_midi.py</code>.';
      return;
    }
    if (!access) return;
    btn.textContent = input ? 'Reconnect' : 'Look again';
    var bits = [];
    if (input) bits.push('<span class="tag g">' + esc(input.name) + '</span>');
    else bits.push('<span class="tag y">No DDJ-FLX4 found</span>' + (names && names.length ? ' MIDI inputs seen: ' + esc(names.join(', ')) : ' Plug it in and switch it on.'));
    if (!settings.enabled) bits.push('Deck detection is off in settings.');
    else if (feed.rkbxWins) bits.push('rkbx_link is live, so it sets the decks; the controller is a backup.');
    else if (input) bits.push(lastMsgAt ? 'LOAD puts the next pick on that deck; the fader you bring up marks it playing.' : 'Press LOAD or move a fader to test.');
    if (feed.last) bits.push('Last: ' + esc(feed.last) + '.');
    $('midiStatus').innerHTML = bits.join(' ');
  }
  function esc(s) { return Live.esc(s); }
  function connect() {
    if (!navigator.requestMIDIAccess) return render();
    navigator.requestMIDIAccess({ sysex: false }).then(function (a) {
      access = a;
      access.onstatechange = pick;
      try { localStorage.setItem('djMidi', '1'); } catch (e) {}
      pick();
    }, function (err) {
      $('midiStatus').textContent = 'MIDI access was refused (' + (err && err.name || 'error') + '). Allow MIDI for this page in the browser\'s site settings.';
    });
  }
  $('midiConnect').addEventListener('click', connect);
  try { if (localStorage.getItem('djMidi') === '1') connect(); } catch (e) {}
  if (!navigator.requestMIDIAccess) render();
  return { feed: function (f, s) { feed = f || {}; settings = s || settings; if (access) render(); } };
})();
