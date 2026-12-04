// Scores, player phone. Adds a score bar under the header: your score, your place, the answer
// timer when someone has buzzed in, your colour, and a Standings button. Reads the same messages
// as the studio display. play.js is not changed.
(function () {
  const { store, topic, esc } = BZ;
  const $ = (id) => document.getElementById(id);
  const game = $('game');
  const header = game && game.querySelector('header');
  if (!header) return;

  const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));

  // ---------- elements ----------
  const bar = document.createElement('div');
  bar.id = 'scoreBar';
  bar.className = 'score-bar hidden';
  bar.innerHTML = `
    <span class="score-mine">Score <strong id="myScore">0</strong> <span id="myDelta"></span></span>
    <span class="score-rank-me" id="myRank"></span>
    <span class="score-chip hidden" id="myTimer" role="timer"></span>
    <input type="color" id="myColor" aria-label="My colour" title="My colour">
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

  // ---------- room changes (join, leave, rejoin) ----------
  function sync() {
    const r = currentRoom();
    if (r === room) return;
    room = r;
    if (client) { client.end(true); client = null; }
    players = [];
    points = {};
    overrides = {};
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
        [topic(room, 'state'), topic(room, 'scores'), topic(room, 'timer'), topic(room, 'colors/#')],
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
  setInterval(paintDot, 300);
})();
