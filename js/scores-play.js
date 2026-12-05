// Scores, player phone. Adds a score bar under the header: your score, your place, the answer
// timer when someone has buzzed in, your colour, your buzzer sound, and a Standings button.
// Reads the same messages as the studio display. play.js is not changed.
(function () {
  const { store, topic, esc } = BZ;
  const $ = (id) => document.getElementById(id);
  const game = $('game');
  const header = game && game.querySelector('header');
  if (!header) return;

  const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));
  const PRESET_LIST = [
    ['standard', 'Standard'], ['ding', 'Ding'], ['horn', 'Horn'], ['laser', 'Laser'],
    ['bell', 'Bell'], ['boing', 'Boing'], ['pop', 'Pop'], ['siren', 'Siren'],
  ];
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
    <select id="mySound" class="score-sound" aria-label="My buzzer sound">${PRESET_LIST.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select>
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
  let soundInfo = {};     // player id -> { preset, locked }, from the sound topic
  let scoresSeen = false;
  let lastMine = null;
  let cfg = null;         // answer timer length, from the admin
  let timerKey = '';
  let timerT0 = 0;

  const myId = () => store.get('playerId', '');
  const pointsOf = (id) => Number(points[id]) || 0;
  const colorOf = (p) => (p && overrides[p.id]) || (p && p.color) || '#888888';
  function ranked() {
    return players
      .map((p) => ({ p, pts: pointsOf(p.id) }))
      .sort((a, b) => b.pts - a.pts || a.p.slot - b.p.slot);
  }
  function buzzKey(s) { return s && s.phase === 'buzzed' && s.winner ? `${s.armId}:${s.winner}` : ''; }
  // The room this phone is in. The join form hides #game, so there is no room while it shows.
  function currentRoom() {
    if (game.classList.contains('hidden')) return '';
    return BZ.cleanRoom(new URLSearchParams(location.search).get('room')) || store.get('playRoom', '');
  }

  // ---------- sound: a preview here, when the player picks a sound ----------
  let actx = null;
  function ensureCtx() {
    if (!actx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) actx = new AC(); }
    if (actx && actx.state === 'suspended') actx.resume();
    return actx;
  }
  function tone(freq, ms, type, gain, delay = 0) {
    const c = ensureCtx();
    if (!c) return;
    const t0 = c.currentTime + delay / 1000;
    const osc = c.createOscillator();
    const amp = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    amp.gain.setValueAtTime(gain, t0);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + ms / 1000);
    osc.connect(amp).connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + ms / 1000 + 0.02);
  }
  function sweep(f0, f1, ms, type, gain) {
    const c = ensureCtx();
    if (!c) return;
    const t0 = c.currentTime;
    const osc = c.createOscillator();
    const amp = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t0);
    osc.frequency.exponentialRampToValueAtTime(f1, t0 + ms / 1000);
    amp.gain.setValueAtTime(gain, t0);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + ms / 1000);
    osc.connect(amp).connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + ms / 1000 + 0.02);
  }
  const PRESETS = {
    standard: () => { tone(220, 450, 'sawtooth', 0.2); tone(110, 450, 'square', 0.12); },
    ding: () => { tone(1318, 520, 'sine', 0.22); tone(1976, 400, 'sine', 0.08, 30); },
    horn: () => { tone(233, 520, 'sawtooth', 0.12); tone(311, 520, 'sawtooth', 0.09); },
    laser: () => sweep(1800, 300, 380, 'sine', 0.2),
    bell: () => { tone(880, 1100, 'sine', 0.2); tone(1760, 650, 'sine', 0.06); },
    boing: () => sweep(150, 600, 420, 'triangle', 0.22),
    pop: () => sweep(700, 180, 130, 'sine', 0.2),
    siren: () => { for (let i = 0; i < 4; i++) tone(i % 2 ? 620 : 880, 170, 'triangle', 0.15, i * 170); },
  };

  // ---------- sound choice ----------
  const soundSel = $('mySound');
  soundSel.addEventListener('change', () => {
    const me = myId();
    const cur = soundInfo[me] || {};
    if (!me || !room || cur.locked) { paintSound(); return; }
    const preset = presetOk(soundSel.value) ? soundSel.value : 'standard';
    soundInfo[me] = { preset, locked: false };
    if (client && client.connected) {
      client.publish(topic(room, 'sound/' + me), JSON.stringify({ v: 1, preset, locked: false }), { qos: 1, retain: true });
    }
    PRESETS[preset]();
  });
  function paintSound() {
    const info = soundInfo[myId()] || {};
    if (document.activeElement !== soundSel) soundSel.value = presetOk(info.preset) ? info.preset : 'standard';
    soundSel.disabled = !!info.locked;
    soundSel.title = info.locked ? 'Locked by the host' : 'My buzzer sound';
  }

  // ---------- colour ----------
  const colorInput = $('myColor');
  function publishColor(c) {
    if (!client || !client.connected || !room || !myId()) return;
    client.publish(topic(room, 'colors/' + myId()), JSON.stringify({ v: 1, color: c }), { qos: 1, retain: true });
  }
  colorInput.addEventListener('change', () => {
    const c = colorInput.value.toLowerCase();
    if (!isHex(c) || !room || !myId()) return;
    overrides[myId()] = c;
    publishColor(c);
    paintDot();
    render(false);
  });
  // play.js paints its own colour dot from the host's state; put this phone's chosen colour back on it.
  function paintDot() {
    const me = myId();
    const p = players.find((x) => x.id === me);
    if (!p) return;
    const dot = $('myDot');
    if (dot) dot.style.background = colorOf(p);
    if (document.activeElement !== colorInput) colorInput.value = colorOf(p);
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
    paintSound();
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
    if (m && isHex(m.color)) overrides[id] = m.color.toLowerCase();
    else delete overrides[id];
    paintDot();
    render(false);
  }

  function onSound(id, payload) {
    const m = BZ.parse(payload);
    if (m) soundInfo[id] = { preset: presetOk(m.preset) ? m.preset : 'standard', locked: !!m.locked };
    else delete soundInfo[id];
    paintSound();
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
  setInterval(() => { paintDot(); paintSound(); }, 300);
})();
