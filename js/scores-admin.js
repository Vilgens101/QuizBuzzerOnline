// Admin add-on: scores, answer timer, player colours and sounds (with locks), room lock and admin PIN.
// It reads the state admin.js publishes, and publishes its own retained messages:
// "scores", "timer", "colors/<id>" and "sound/<id>". Each colour and sound message carries a "locked" flag.
(function () {
  const { store, topic, esc } = BZ;
  const $ = (id) => document.getElementById(id);
  const room = BZ.cleanRoom(BZ.params.get('room')) || store.get('hostRoom', '');
  const playersBody = $('players');
  if (!room || !playersBody) return;

  const PRESETS = [
    ['buzz', 'Classic buzzer'], ['ding', 'Ding ding'], ['chime', 'Doorbell'], ['laser', 'Laser'],
    ['boing', 'Boing'], ['arcade', 'Arcade coin'], ['fanfare', 'Fanfare'], ['honk', 'Honk'],
    ['alarm', 'Alarm'], ['bubble', 'Bubble pop'], ['robot', 'Robot'], ['whistle', 'Slide whistle'],
  ];
  const presetOk = (k) => PRESETS.some((p) => p[0] === k);
  const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));

  function cleanTimer(c) {
    const seconds = Math.min(300, Math.max(0, Math.round(Number(c && c.seconds)) || 0));
    // older settings said "reopen" or "next"; both now mean "count as wrong"
    return { seconds, action: c && c.action && c.action !== 'sound' ? 'wrong' : 'sound' };
  }

  // ---------- saved values ----------
  let rules = Object.assign({ correct: 100, wrong: 50, negative: false }, store.get('scoreRules', {}));
  let timerCfg = cleanTimer(store.get('timerSettings', { seconds: 10, action: 'sound' }));
  let presetMap = store.get('presets.' + room, {});   // player id -> { preset, locked }
  // lastN: newest Correct/Wrong result already counted, so a reload never counts one twice.
  let record = store.get('scores.' + room, null);
  const fresh = !record;
  if (!record) record = { lastN: null, points: {} };
  let lastState = null;
  let client = null;

  const clampPts = (v) => (rules.negative ? v : Math.max(0, v));
  const readColors = () => store.get('colors.' + room, {});
  const readLocks = () => store.get('colorLocks.' + room, {});
  const playerOf = (id) => ((lastState && lastState.players) || []).find((p) => p.id === id);
  const colorNow = (id) => {
    const p = playerOf(id);
    return (readColors()[id] || (p && BZ.safeColor(p.color)) || '#888888').toLowerCase();
  };

  // ---------- scores panel ----------
  const scorePanel = document.createElement('section');
  scorePanel.id = 'scoreAdmin';
  scorePanel.className = 'panel score-admin';
  scorePanel.innerHTML = `
    <div class="row score-head">
      <h3 style="margin:0">Scores</h3>
      <button class="small" id="scoreReset">Reset scores</button>
    </div>
    <details class="score-rules">
      <summary>Points <span class="summary-note" id="ruleSummary"></span></summary>
      <div class="score-rules-grid">
        <div><label for="ruleCorrect">Correct (+)</label><input id="ruleCorrect" type="number" min="0" step="1"></div>
        <div><label for="ruleWrong">Wrong (−)</label><input id="ruleWrong" type="number" min="0" step="1"></div>
      </div>
      <label class="check"><input type="checkbox" id="ruleNeg"> Allow negative scores</label>
      <p class="mode-help">Used from the next result on. Put 0 in Wrong for no penalty.</p>
    </details>
    <table class="score-table">
      <thead><tr><th>Colour</th><th>Player</th><th>Sound</th><th>Lock colour</th><th>Lock sound</th><th>Score</th><th></th></tr></thead>
      <tbody id="scoreRows"></tbody>
    </table>
    <p class="muted small-text">Players can change their own colour and sound while nobody else has it. A lock stops them changing it; you can always change it. Colour and sound show on the TV and on the phone.</p>`;
  playersBody.closest('section').after(scorePanel);
  const rowsEl = scorePanel.querySelector('#scoreRows');
  const ruleCorrect = scorePanel.querySelector('#ruleCorrect');
  const ruleWrong = scorePanel.querySelector('#ruleWrong');
  const ruleNeg = scorePanel.querySelector('#ruleNeg');

  // ---------- answer timer panel ----------
  const timerPanel = document.createElement('section');
  timerPanel.id = 'timerAdmin';
  timerPanel.className = 'panel score-admin';
  timerPanel.innerHTML = `
    <div class="row score-head">
      <h3 style="margin:0">Answer timer</h3>
      <span class="muted small-text" id="timerLive"></span>
    </div>
    <div class="score-rules-grid">
      <div><label for="timerSec">Seconds (0 = off)</label><input id="timerSec" type="number" min="0" max="300" step="1"></div>
      <div><label for="timerAct">When time runs out</label>
        <select id="timerAct">
          <option value="sound">Alert only, host judges</option>
          <option value="wrong">Count as wrong</option>
        </select>
      </div>
    </div>
    <p class="mode-help">The timer starts when someone buzzes in. "Count as wrong" records the Wrong and keeps the verdict on screen until you pass on or reopen the buzzers.</p>`;
  scorePanel.after(timerPanel);
  const timerSec = timerPanel.querySelector('#timerSec');
  const timerAct = timerPanel.querySelector('#timerAct');
  const timerLive = timerPanel.querySelector('#timerLive');

  // ---------- room and login panel ----------
  const loginPanel = document.createElement('section');
  loginPanel.id = 'roomAdmin';
  loginPanel.className = 'panel score-admin';
  loginPanel.innerHTML = `
    <div class="row score-head"><h3 style="margin:0">Room and login</h3></div>
    <label class="check"><input type="checkbox" id="roomOpen"> New players can join</label>
    <div class="score-rules-grid">
      <div><label for="pinInput">Admin PIN (empty removes it)</label><input id="pinInput" type="password" autocomplete="new-password"></div>
      <div><label>&nbsp;</label><button id="pinSave">Save PIN</button></div>
    </div>
    <p class="mode-help" id="pinNote">When a PIN is set, this page asks for it before it opens in a new tab. It stops other people at this computer; it is not real security.</p>`;
  timerPanel.after(loginPanel);
  const roomOpen = loginPanel.querySelector('#roomOpen');
  roomOpen.checked = !store.get('roomLocked.' + room, false);
  roomOpen.addEventListener('change', () => store.set('roomLocked.' + room, !roomOpen.checked));

  // ---------- points ----------
  function pointsOf(id) { return Number(record.points[id]) || 0; }
  function saveRecord() { store.set('scores.' + room, record); }
  function publishScores() {
    if (!client || !client.connected) return;
    client.publish(topic(room, 'scores'), JSON.stringify({ v: 1, points: record.points, ts: Date.now() }), { qos: 1, retain: true });
  }
  function persist() { saveRecord(); publishScores(); }

  function award(r) {
    const delta = r.ok ? (Number(rules.correct) || 0) : -(Number(rules.wrong) || 0);
    record.points[r.id] = clampPts(pointsOf(r.id) + delta);
  }

  // ---------- answer timer ----------
  // The countdown starts when a buzz is shown here. It is keyed on the buzz, so a new buzz or a
  // pass on starts a new countdown, and a judgement stops the current one.
  let timerKey = '';
  let timerStart = 0;
  let timerDone = null;   // timeout handle while counting down
  let timerPoll = null;   // refreshes the readout every quarter second

  function buzzKey(s) { return s && s.phase === 'buzzed' && s.winner ? `${s.armId}:${s.winner}` : ''; }

  function showLive() {
    let text;
    if (!timerCfg.seconds) text = 'Off';
    else if (!timerKey) text = 'Waiting for a buzz';
    else if (!timerDone) text = "Time's up";
    else {
      const left = Math.max(0, Math.ceil((timerCfg.seconds * 1000 - (performance.now() - timerStart)) / 1000));
      text = `${left} s left`;
    }
    timerLive.textContent = text;
  }

  function syncTimer(key) {
    if (key === timerKey) return;
    timerKey = key;
    clearTimeout(timerDone);
    clearInterval(timerPoll);
    timerDone = null;
    timerPoll = null;
    if (key && timerCfg.seconds > 0) {
      timerStart = performance.now();
      timerDone = setTimeout(expire, timerCfg.seconds * 1000);
      timerPoll = setInterval(showLive, 250);
    }
    showLive();
  }

  function expire() {
    timerDone = null;
    clearInterval(timerPoll);
    timerPoll = null;
    showLive();
    if (!lastState || lastState.phase !== 'buzzed' || buzzKey(lastState) !== timerKey) return;
    if (timerCfg.action === 'wrong') $('btnWrongReopen').click();
  }

  function publishTimer() {
    if (!client || !client.connected) return;
    client.publish(topic(room, 'timer'), JSON.stringify({ v: 1, seconds: timerCfg.seconds, action: timerCfg.action }), { qos: 1, retain: true });
  }

  function showTimerInputs() {
    timerSec.value = timerCfg.seconds;
    timerAct.value = timerCfg.action;
  }

  function readTimer() {
    timerCfg = cleanTimer({ seconds: timerSec.value, action: timerAct.value });
    store.set('timerSettings', timerCfg);
    publishTimer();
    if (timerKey) { const k = timerKey; timerKey = ''; syncTimer(k); }   // restart the open countdown
    showLive();
  }
  timerSec.addEventListener('change', readTimer);
  timerAct.addEventListener('change', readTimer);

  // ---------- sounds and colours ----------
  function publishSound(id) {
    if (!client || !client.connected) return;
    const s = presetMap[id] || {};
    client.publish(topic(room, 'sound/' + id), JSON.stringify({ v: 1, preset: presetOk(s.preset) ? s.preset : 'buzz', locked: !!s.locked }), { qos: 1, retain: true });
  }
  function setSound(id, preset, locked) {
    presetMap[id] = { preset: presetOk(preset) ? preset : 'buzz', locked: !!locked };
    store.set('presets.' + room, presetMap);
    publishSound(id);
    renderRows();
  }
  function publishColor(id, c) {
    if (!client || !client.connected) return;
    client.publish(topic(room, 'colors/' + id), JSON.stringify({ v: 1, color: c, locked: !!readLocks()[id] }), { qos: 1, retain: true });
  }
  function setColorLock(id, locked) {
    const locks = readLocks();
    locks[id] = !!locked;
    store.set('colorLocks.' + room, locks);
    const c = colorNow(id);
    const colors = readColors();
    colors[id] = c;
    store.set('colors.' + room, colors);
    publishColor(id, c);
    renderRows();
  }

  // ---------- admin PIN ----------
  // A PIN is asked for once per tab. This is a simple lock on the page, not real security.
  function hashPin(s) {
    let h = 5381;
    for (const ch of String(s)) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
    return 'p' + h.toString(16);
  }
  const pinHash = store.get('adminPin', '');
  const unlockKey = 'gsbuzz.unlocked.' + room;
  function showGate() {
    const gate = document.createElement('div');
    gate.id = 'adminGate';
    gate.innerHTML = `
      <form class="gate-card panel">
        <h2 style="margin:0">Enter admin PIN</h2>
        <label for="gatePin">PIN</label>
        <input id="gatePin" type="password" autocomplete="current-password">
        <p class="gate-err" id="gateErr" role="alert"></p>
        <button class="primary" type="submit">Unlock</button>
      </form>`;
    document.body.appendChild(gate);
    gate.querySelector('form').addEventListener('submit', (e) => {
      e.preventDefault();
      if (hashPin(gate.querySelector('#gatePin').value) === pinHash) {
        sessionStorage.setItem(unlockKey, pinHash);
        gate.remove();
      } else {
        gate.querySelector('#gateErr').textContent = 'Wrong PIN.';
      }
    });
    setTimeout(() => gate.querySelector('#gatePin').focus(), 0);
  }
  if (pinHash && sessionStorage.getItem(unlockKey) !== pinHash) showGate();

  loginPanel.querySelector('#pinSave').onclick = () => {
    const v = loginPanel.querySelector('#pinInput').value;
    const h = v ? hashPin(v) : '';
    store.set('adminPin', h);
    if (h) sessionStorage.setItem(unlockKey, h); else sessionStorage.removeItem(unlockKey);
    loginPanel.querySelector('#pinInput').value = '';
    loginPanel.querySelector('#pinNote').textContent = h ? 'PIN saved. It is asked for the next time this page opens in a new tab.' : 'PIN removed.';
  };

  // ---------- points rules ----------
  function showRules() {
    ruleCorrect.value = rules.correct;
    ruleWrong.value = rules.wrong;
    ruleNeg.checked = !!rules.negative;
    scorePanel.querySelector('#ruleSummary').textContent = `· +${rules.correct} / −${rules.wrong}`;
  }
  function readRules() {
    const c = Math.max(0, Math.round(Number(ruleCorrect.value)) || 0);
    const w = Math.max(0, Math.round(Number(ruleWrong.value)) || 0);
    rules = { correct: c, wrong: w, negative: ruleNeg.checked };
    store.set('scoreRules', rules);
    showRules();
    renderRows();
  }
  [ruleCorrect, ruleWrong, ruleNeg].forEach((el) => el.addEventListener('change', readRules));

  // ---------- table ----------
  function renderRows() {
    // don't rebuild the table while someone is typing or choosing in it
    const a = document.activeElement;
    if (a && (a.tagName === 'INPUT' || a.tagName === 'SELECT') && rowsEl.contains(a)) return;
    const step = rules.correct || 1;
    const list = lastState && Array.isArray(lastState.players) ? lastState.players : [];
    const locks = readLocks();
    const rows = list
      .map((p) => ({ p, pts: pointsOf(p.id) }))
      .sort((x, y) => y.pts - x.pts || x.p.slot - y.p.slot);
    rowsEl.innerHTML = rows.map(({ p, pts }) => {
      const c = colorNow(p.id);
      const s = presetMap[p.id] || {};
      const preset = presetOk(s.preset) ? s.preset : 'buzz';
      return `
      <tr data-id="${esc(p.id)}">
        <td class="num"><input type="color" class="swatch" value="${esc(c)}" aria-label="Colour for ${esc(p.name)}"></td>
        <td class="${p.online ? '' : 'offline-name'}">${esc(p.name)}</td>
        <td><select class="preset" aria-label="Sound for ${esc(p.name)}">${PRESETS.map(([k, l]) => `<option value="${k}"${k === preset ? ' selected' : ''}>${l}</option>`).join('')}</select></td>
        <td class="num"><input type="checkbox" class="colorlock" aria-label="Lock colour for ${esc(p.name)}"${locks[p.id] ? ' checked' : ''}></td>
        <td class="num"><input type="checkbox" class="lockbox" aria-label="Lock sound for ${esc(p.name)}"${s.locked ? ' checked' : ''}></td>
        <td class="num"><input type="number" step="1" value="${pts}" aria-label="Score for ${esc(p.name)}"></td>
        <td class="num"><div class="score-adj">
          <button class="small" data-act="minus" aria-label="Take ${step} from ${esc(p.name)}">−</button>
          <button class="small" data-act="plus" aria-label="Add ${step} to ${esc(p.name)}">+</button>
        </div></td>
      </tr>`;
    }).join('') || '<tr><td class="muted">Nobody yet. Scan the code to join.</td></tr>';
  }

  rowsEl.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const id = b.closest('tr').dataset.id;
    const step = rules.correct || 1;
    record.points[id] = clampPts(pointsOf(id) + (b.dataset.act === 'plus' ? step : -step));
    persist();
    renderRows();
  });
  rowsEl.addEventListener('change', (e) => {
    const input = e.target.closest('input, select');
    if (!input) return;
    const id = input.closest('tr').dataset.id;
    if (input.type === 'color') {
      const c = input.value.toLowerCase();
      if (!isHex(c)) return;
      const colors = readColors();
      colors[id] = c;
      store.set('colors.' + room, colors);
      publishColor(id, c);
      renderRows();
      return;
    }
    if (input.tagName === 'SELECT') { setSound(id, input.value, (presetMap[id] || {}).locked); return; }
    if (input.classList.contains('colorlock')) { setColorLock(id, input.checked); return; }
    if (input.classList.contains('lockbox')) { setSound(id, (presetMap[id] || {}).preset, input.checked); return; }
    const v = clampPts(Math.round(Number(input.value)));
    if (Number.isFinite(v)) { record.points[id] = v; persist(); }
    renderRows();
  });

  scorePanel.querySelector('#scoreReset').onclick = () => {
    if (!confirm(`Reset every score in room ${room} to 0? This cannot be undone.`)) return;
    record.points = {};
    persist();
    renderRows();
  };

  // ---------- messages ----------
  function onSound(id, payload) {
    const m = BZ.parse(payload);
    if (m) presetMap[id] = { preset: presetOk(m.preset) ? m.preset : 'buzz', locked: !!m.locked };
    else delete presetMap[id];
    store.set('presets.' + room, presetMap);
    renderRows();
  }

  function onColor(id, payload) {
    const colors = readColors();
    const locks = readLocks();
    const m = BZ.parse(payload);
    if (m && isHex(m.color)) colors[id] = m.color.toLowerCase(); else delete colors[id];
    if (m) locks[id] = !!m.locked; else delete locks[id];
    store.set('colors.' + room, colors);
    store.set('colorLocks.' + room, locks);
    renderRows();
  }

  // Score state from admin.js: count each new Correct or Wrong once.
  function onState(s) {
    if (!s) return;
    lastState = s;
    const r = s.result;
    const n = r ? (Number(r.n) || 0) : 0;
    if (record.lastN === null) {
      record.lastN = n;          // first look: count nothing that was already there
      saveRecord();
    } else if (r && n > record.lastN) {
      record.lastN = n;
      award(r);
      persist();
    }
    syncTimer(buzzKey(s));
    renderRows();
  }

  // ---------- connection ----------
  showRules();
  showTimerInputs();
  renderRows();
  showLive();
  client = BZ.connect({
    role: 'host-scores',
    onConnect: () => {
      client.subscribe([topic(room, 'state'), topic(room, 'sound/#'), topic(room, 'colors/#')], { qos: 1 });
      if (!fresh) publishScores();   // put this browser's totals back on the broker if they were lost
      publishTimer();
    },
  });
  client.on('message', (t, payload) => {
    if (t.endsWith('/state')) onState(BZ.cleanState(BZ.parse(payload)));
    else if (t.includes('/sound/')) onSound(t.split('/sound/')[1], payload);
    else if (t.includes('/colors/')) onColor(t.split('/colors/')[1], payload);
  });
})();
