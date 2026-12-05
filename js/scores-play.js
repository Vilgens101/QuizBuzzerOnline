// Scores, player phone. Adds a score bar under the header: your score, your place, the answer
// timer when someone has buzzed in, your colour and buzzer sound, and a Standings button.
// You can change your colour and sound while nobody else has them. The host can lock either one.
// Reads the same messages as the studio display. play.js is not changed.
(function () {
  const { store, topic, esc } = BZ;
  const $ = (id) => document.getElementById(id);
  const game = $('game');
  const header = game && game.querySelector('header');
  if (!header) return;

  const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));
  const PRESET_LIST = [
    ['buzz', 'Classic buzzer'], ['ding', 'Ding ding'], ['chime', 'Doorbell'], ['laser', 'Laser'],
    ['boing', 'Boing'], ['arcade', 'Arcade coin'], ['fanfare', 'Fanfare'], ['honk', 'Honk'],
    ['alarm', 'Alarm'], ['bubble', 'Bubble pop'], ['robot', 'Robot'], ['whistle', 'Slide whistle'],
  ];
  const PRESET_LABEL = Object.fromEntries(PRESET_LIST);
  const presetOk = (k) => PRESET_LIST.some((p) => p[0] === k);

  // ---------- elements ----------
  const bar = document.createElement('div');
  bar.id = 'scoreBar';
  bar.className = 'score-bar hidden';
  bar.innerHTML = `
    <span class="score-mine">Score <strong id="myScore">0</strong> <span id="myDelta"></span></span>
    <span class="score-rank-me" id="myRank"></span>
    <span class="score-chip hidden" id="myTimer" role="timer"></span>
    <input type="color" id="myColor" aria-label="My colour" title="My colour">
    <select id="mySound" class="score-sound" aria-label="My buzzer sound">${PRESET_LIST.map(([k, l]) => `<option value="${k}" data-label="${l}">${l}</option>`).join('')}</select>
    <span class="score-note" id="myNote" role="status"></span>
    <button type="button" class="small" id="btnStandings">Standings</button>`;
  header.after(bar);

  const overlay = document.createElement('div');
  overlay.id = 'standings';
  overlay.className = 'standings hidden';
  overlay.innerHTML = `
    <div class="standings-card" role="dialog" aria-label="Standings">
      <div class="row score-head">
        <strong>Standings</strong>
        <button type="button" class="small" id="btnCloseStandings">Close</button>
      </div>
      <ol class="standings-list" id="standingsList"></ol>
    </div>`;
  document.body.appendChild(overlay);

  // ---------- state ----------
  let room = '';
  let client = null;
  let players = [];
  let points = {};
  let overrides = {};     // player id -> colour, from the colours topic
  let colorLock = {};     // player id -> true when the host locked that colour
  let soundInfo = {};     // player id -> { preset, locked }, from the sound topic
  let scoresSeen = false;
  let lastMine = null;
  let cfg = null;         // answer timer length, from the admin
  let timerKey = '';
  let timerT0 = 0;
  let noteTimer = 0;

  const myId = () => store.get('playerId', '');
  const pointsOf = (id) => Number(points[id]) || 0;
  const colorOf = (p) => ((p && overrides[p.id]) || (p && p.color) || '#888888').toLowerCase();
  const presetOfPlayer = (id) => (soundInfo[id] && presetOk(soundInfo[id].preset) ? soundInfo[id].preset : 'buzz');
  function ranked() {
    return players
      .map((p) => ({ p, pts: pointsOf(p.id) }))
      .sort((a, b) => b.pts - a.pts || a.p.slot - b.p.slot);
  }
  // Taken means another player in this room uses it now. Your own choice never counts against you.
  const colorTaken = (c, me) => players.some((p) => p.id !== me && colorOf(p) === c);
  const presetTaken = (k, me) => players.some((p) => p.id !== me && soundInfo[p.id] && soundInfo[p.id].preset === k);
  function buzzKey(s) { return s && s.phase === 'buzzed' && s.winner ? `${s.armId}:${s.winner}` : ''; }
  // The room this phone is in. The join form hides #game, so there is no room while it shows.
  function currentRoom() {
    if (game.classList.contains('hidden')) return '';
    return BZ.cleanRoom(new URLSearchParams(location.search).get('room')) || store.get('playRoom', '');
  }
  function note(text) {
    const el = $('myNote');
    el.textContent = text;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { el.textContent = ''; }, 2500);
  }

  // ---------- sound: a preview here, when the player picks a sound ----------
  let actx = null;
  function ensureCtx() {
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* not supported */ }
    if (!actx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) actx = new AC(); }
    if (actx && actx.state === 'suspended') actx.resume();
    return actx;
  }
  // Buzzer presets: the same sounds as the Buzzers game (index.html). Times are in seconds.
  function ptone(freq, start, dur, type = 'square', vol = 0.25, endFreq = null) {
    const c = ensureCtx();
    if (!c) return;
    const t = c.currentTime + start;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + 0.05);
  }
  const PRESETS = {
    buzz: () => { ptone(110, 0, .6, 'sawtooth', .3); ptone(116, 0, .6, 'square', .15); },
    ding: () => { ptone(1320, 0, .5, 'sine', .4); ptone(1320, .25, .7, 'sine', .4); },
    chime: () => { ptone(659, 0, .6, 'triangle', .4); ptone(523, .3, .9, 'triangle', .4); },
    laser: () => ptone(1800, 0, .45, 'sawtooth', .25, 120),
    boing: () => ptone(150, 0, .5, 'sine', .5, 600),
    arcade: () => { ptone(988, 0, .08, 'square', .2); ptone(1319, .08, .4, 'square', .2); },
    fanfare: () => { [523, 659, 784, 1047].forEach((f, i) => ptone(f, i * .1, i === 3 ? .5 : .12, 'square', .2)); },
    honk: () => { ptone(330, 0, .18, 'sawtooth', .3); ptone(330, .24, .3, 'sawtooth', .3); },
    alarm: () => { for (let i = 0; i < 4; i++) ptone(i % 2 ? 660 : 880, i * .12, .12, 'square', .2); },
    bubble: () => { ptone(400, 0, .1, 'sine', .4, 1200); ptone(500, .12, .1, 'sine', .4, 1500); ptone(600, .24, .12, 'sine', .4, 1800); },
    robot: () => { [300, 200, 400, 250].forEach((f, i) => ptone(f, i * .09, .09, 'square', .2)); },
    whistle: () => ptone(500, 0, .6, 'sine', .35, 2000),
  };

  // ---------- colour and sound choice ----------
  const colorInput = $('myColor');
  const soundSel = $('mySound');

  function publishColor(c) {
    if (!client || !client.connected || !room || !myId()) return;
    client.publish(topic(room, 'colors/' + myId()), JSON.stringify({ v: 1, color: c, locked: false }), { qos: 1, retain: true });
  }
  colorInput.addEventListener('change', () => {
    const me = myId();
    const c = colorInput.value.toLowerCase();
    if (!isHex(c) || !room || !me) return;
    if (colorLock[me]) { note('Locked by the host'); paintControls(); return; }
    if (colorTaken(c, me)) { note('Someone else has that colour'); paintControls(); return; }
    overrides[me] = c;
    publishColor(c);
    paintDot();
    paintControls();
    render(false);
  });

  soundSel.addEventListener('change', () => {
    const me = myId();
    const preset = soundSel.value;
    if (!me || !room) return;
    if ((soundInfo[me] || {}).locked) { note('Locked by the host'); paintControls(); return; }
    if (presetTaken(preset, me)) { note('Someone else has that sound'); paintControls(); return; }
    soundInfo[me] = { preset, locked: false };
    if (client && client.connected) {
      client.publish(topic(room, 'sound/' + me), JSON.stringify({ v: 1, preset, locked: false }), { qos: 1, retain: true });
    }
    PRESETS[preset]();
    paintControls();
  });

  // Show what this phone may change: locks, and sounds other players already have are greyed out.
  function paintControls() {
    const me = myId();
    const p = players.find((x) => x.id === me);
    const cLocked = !!colorLock[me];
    colorInput.disabled = !p || cLocked;
    colorInput.title = cLocked ? 'Locked by the host' : 'Pick a colour nobody else has';
    if (p && document.activeElement !== colorInput) colorInput.value = colorOf(p);

    const sInfo = soundInfo[me] || {};
    soundSel.disabled = !p || !!sInfo.locked;
    soundSel.title = sInfo.locked ? 'Locked by the host' : 'Pick a sound nobody else has';
    for (const opt of soundSel.options) {
      const taken = presetTaken(opt.value, me);
      opt.disabled = taken;
      opt.textContent = PRESET_LABEL[opt.value] + (taken ? ' (taken)' : '');
    }
    if (document.activeElement !== soundSel) soundSel.value = presetOfPlayer(me);
  }

  // play.js paints its own colour dot from the host's state; put this phone's colour back on it.
  function paintDot() {
    const me = myId();
    const p = players.find((x) => x.id === me);
    if (!p) return;
    const dot = $('myDot');
    if (dot) dot.style.background = colorOf(p);
  }

  // ---------- drawing ----------
  function showChange(d) {
    $('myDelta').innerHTML = `<em class="score-delta${d < 0 ? ' down' : ''}">${d > 0 ? '+' : ''}${d}</em>`;
    bar.classList.remove('pop');
    void bar.offsetWidth;   // restart the pop animation
    bar.classList.add('pop');
  }

  function drawStandings() {
    const me = myId();
    const order = ranked();
    $('standingsList').innerHTML = order.map(({ p, pts }) => {
      const place = 1 + order.filter((r) => r.pts > pts).length;
      return `<li class="${p.id === me ? 'me' : ''}">
        <span class="standings-rank">${place}</span>
        <span class="score-dot" style="background:${esc(colorOf(p))}"></span>
        <span class="standings-name">${esc(p.name)}${p.online ? '' : ' <span class="muted">· offline</span>'}</span>
        <span class="standings-pts">${pts}</span>
      </li>`;
    }).join('') || '<li class="muted">No players yet</li>';
  }

  function render(animate) {
    const me = myId();
    const order = ranked();
    const mine = pointsOf(me);
    const inGame = players.some((p) => p.id === me);
    const place = 1 + order.filter((r) => r.pts > mine).length;
    $('myScore').textContent = mine;
    $('myRank').textContent = inGame ? `#${place} of ${order.length}` : '';
    if (animate && lastMine !== null && mine !== lastMine) showChange(mine - lastMine);
    lastMine = mine;
    paintDot();
    paintControls();
    if (!overlay.classList.contains('hidden')) drawStandings();
  }

  // ---------- answer timer ----------
  function syncTimer(key) {
    if (key === timerKey) return;
    timerKey = key;
    timerT0 = performance.now();
    tickTimer();
  }

  function tickTimer() {
    const chip = $('myTimer');
    const on = Boolean(timerKey && cfg);
    chip.classList.toggle('hidden', !on);
    if (!on) return;
    const total = cfg.seconds * 1000;
    const left = Math.max(0, total - (performance.now() - timerT0));
    const secs = Math.ceil(left / 1000);
    chip.textContent = left > 0 ? `${secs} s` : "Time's up";
    chip.classList.toggle('low', left > 0 && secs <= 3);
  }

  function onTimer(m) {
    cfg = m && Number(m.seconds) > 0 ? { seconds: Number(m.seconds) } : null;
    tickTimer();
  }

  function onColor(id, payload) {
    const m = BZ.parse(payload);
    if (m && isHex(m.color)) overrides[id] = m.color.toLowerCase(); else delete overrides[id];
    if (m) colorLock[id] = !!m.locked; else delete colorLock[id];
    paintDot();
    render(false);
  }

  function onSound(id, payload) {
    const m = BZ.parse(payload);
    if (m) soundInfo[id] = { preset: presetOk(m.preset) ? m.preset : 'buzz', locked: !!m.locked };
    else delete soundInfo[id];
    paintControls();
  }

  // ---------- room changes (join, leave, rejoin) ----------
  function sync() {
    const r = currentRoom();
    if (r === room) return;
    room = r;
    if (client) { client.end(true); client = null; }
    players = [];
    points = {};
    overrides = {};
    colorLock = {};
    soundInfo = {};
    scoresSeen = false;
    lastMine = null;
    cfg = null;
    timerKey = '';
    if (!room) {
      bar.classList.add('hidden');
      overlay.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    const c = BZ.connect({
      role: 'player-scores',
      onConnect: () => c.subscribe(
        [topic(room, 'state'), topic(room, 'scores'), topic(room, 'timer'), topic(room, 'colors/#'), topic(room, 'sound/#')],
        { qos: 1 }
      ),
    });
    client = c;
    c.on('message', (t, payload) => {
      if (client !== c) return;   // a message from a room we already left
      if (t.endsWith('/state')) {
        const s = BZ.cleanState(BZ.parse(payload));
        players = s && Array.isArray(s.players) ? s.players : [];
        syncTimer(buzzKey(s));
        render(false);
      } else if (t.endsWith('/scores')) {
        const m = BZ.parse(payload);
        points = m && m.points && typeof m.points === 'object' ? m.points : {};
        const first = !scoresSeen;
        scoresSeen = true;
        render(!first);   // animate changes, not the totals loaded on joining
      } else if (t.endsWith('/timer')) {
        onTimer(BZ.parse(payload));
      } else if (t.includes('/colors/')) {
        onColor(t.split('/colors/')[1], payload);
      } else if (t.includes('/sound/')) {
        onSound(t.split('/sound/')[1], payload);
      }
    });
    render(false);
  }

  // ---------- buttons ----------
  $('btnStandings').onclick = () => { drawStandings(); overlay.classList.remove('hidden'); };
  $('btnCloseStandings').onclick = () => overlay.classList.add('hidden');
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.classList.add('hidden'); });

  sync();
  setInterval(sync, 1000);
  setInterval(tickTimer, 200);
  setInterval(() => { paintDot(); paintControls(); }, 300);
})();
