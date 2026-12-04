// Scores, answer timer, colours and "After Wrong", admin page. Adds panels under the Players
// panel and a choice above the buttons. It reads only the state admin.js publishes, and publishes
// its own retained "scores", "timer" and "colors/<id>" messages. admin.js is not changed.
(function () {
  const { store, topic, esc } = BZ;
  const $ = (id) => document.getElementById(id);
  const room = BZ.cleanRoom(BZ.params.get('room')) || store.get('hostRoom', '');
  const playersBody = $('players');
  if (!room || !playersBody) return;

  const ACTIONS = ['sound', 'reopen', 'next'];
  const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));
  function cleanTimer(c) {
    const seconds = Math.min(300, Math.max(0, Math.round(Number(c && c.seconds)) || 0));
    return { seconds, action: ACTIONS.includes(c && c.action) ? c.action : 'sound' };
  }

  // ---------- saved values ----------
  let rules = Object.assign({ correct: 100, wrong: 50 }, store.get('scoreRules', {}));
  let timerCfg = cleanTimer(store.get('timerSettings', { seconds: 10, action: 'sound' }));
  let colorOverrides = store.get('colors.' + room, {});
  let wrongMode = store.get('wrongMode', 'hold') === 'reopen' ? 'reopen' : 'hold';
  // lastN: newest Correct/Wrong result already counted, so a reload never counts one twice.
  // It stays null until the first state arrives in this browser; results already on screen are not counted.
  let record = store.get('scores.' + room, null);
  const fresh = !record;
  if (!record) record = { lastN: null, points: {} };
  let lastState = null;
  let client = null;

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
      <p class="mode-help">Used from the next result on. Put 0 in Wrong for no penalty. Scores are saved in this browser, so run the admin page from the same browser for the whole event.</p>
    </details>
    <table class="score-table"><tbody id="scoreRows"></tbody></table>
    <p class="muted small-text">The colour box sets a player's colour on the TV and their phone. − and + move a score by the Correct value. Type a number to set it exactly.</p>`;
  playersBody.closest('section').after(scorePanel);
  const rowsEl = scorePanel.querySelector('#scoreRows');
  const ruleCorrect = scorePanel.querySelector('#ruleCorrect');
  const ruleWrong = scorePanel.querySelector('#ruleWrong');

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
          <option value="reopen">Count as wrong, reopen</option>
          <option value="next">Count as wrong, pass on</option>
        </select>
      </div>
    </div>
    <p class="mode-help">The timer starts when someone buzzes in. The studio display and phones show it. Changing the length during a question restarts that countdown.</p>`;
  scorePanel.after(timerPanel);
  const timerSec = timerPanel.querySelector('#timerSec');
  const timerAct = timerPanel.querySelector('#timerAct');
  const timerLive = timerPanel.querySelector('#timerLive');

  // ---------- after Wrong ----------
  // admin.js reopens the buzzers 0.9 s after every Wrong. In "Hold" mode the Wrong button and the W key
  // take the pass-on path instead: the same result is recorded, but the buzzers stay shut.
  const holdBar = document.createElement('div');
  holdBar.id = 'afterWrong';
  holdBar.className = 'after-wrong';
  holdBar.innerHTML = `
    <span class="muted small-text">After Wrong</span>
    <div class="seg" role="group" aria-label="After Wrong">
      <button type="button" data-mode="hold">Hold for me</button>
      <button type="button" data-mode="reopen">Reopen now</button>
    </div>
    <p class="mode-help" style="flex-basis:100%;margin:0">Hold keeps the buzzers shut after a Wrong. Press Space to open them again. If someone is waiting in line, Wrong passes to them.</p>`;
  $('controls').before(holdBar);

  const hintEl = $('wrongHint');
  const wantHint = () => (wrongMode === 'hold' ? 'hold · W' : 'reopen · W');
  function showWrongMode() {
    holdBar.querySelectorAll('button[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === wrongMode)));
    if (hintEl) hintEl.textContent = wantHint();
  }
  holdBar.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (!b) return;
    wrongMode = b.dataset.mode;
    store.set('wrongMode', wrongMode);
    showWrongMode();
  });
  // admin.js rewrites the Wrong hint on every redraw; put back the hint that matches the mode
  if (hintEl) new MutationObserver(() => {
    if (hintEl.textContent !== wantHint()) hintEl.textContent = wantHint();
  }).observe(hintEl, { childList: true, characterData: true, subtree: true });

  let bypass = false;   // true while this script presses Wrong itself for the timer's "reopen"
  function passOnInstead() {
    const next = $('btnWrongNext');
    next.disabled = false;   // admin.js resets the buttons on its next redraw
    next.click();
  }
  function clickReopen() {
    bypass = true;
    try { $('btnWrongReopen').click(); } finally { bypass = false; }
  }
  document.addEventListener('click', (e) => {
    if (wrongMode !== 'hold' || bypass) return;
    const btn = e.target.closest && e.target.closest('#btnWrongReopen');
    if (!btn || btn.disabled) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    passOnInstead();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (wrongMode !== 'hold' || bypass) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.matches && e.target.matches('input, textarea, select')) return;
    if (String(e.key).toLowerCase() !== 'w') return;
    if ($('btnWrongReopen').disabled) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    passOnInstead();
  }, true);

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
    record.points[r.id] = pointsOf(r.id) + delta;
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
    if (timerCfg.action === 'reopen') clickReopen();
    else if (timerCfg.action === 'next') passOnInstead();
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

  // ---------- state from admin.js ----------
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

  // ---------- rules ----------
  function showRules() {
    ruleCorrect.value = rules.correct;
    ruleWrong.value = rules.wrong;
    scorePanel.querySelector('#ruleSummary').textContent = `· +${rules.correct} / −${rules.wrong}`;
  }
  function readRules() {
    const c = Math.max(0, Math.round(Number(ruleCorrect.value)) || 0);
    const w = Math.max(0, Math.round(Number(ruleWrong.value)) || 0);
    rules = { correct: c, wrong: w };
    store.set('scoreRules', rules);
    showRules();
    renderRows();
  }
  ruleCorrect.addEventListener('change', readRules);
  ruleWrong.addEventListener('change', readRules);

  // ---------- colours ----------
  function publishColor(id, c) {
    if (!client || !client.connected) return;
    client.publish(topic(room, 'colors/' + id), JSON.stringify({ v: 1, color: c }), { qos: 1, retain: true });
  }

  // ---------- score table ----------
  function renderRows() {
    // don't rebuild the table while someone is typing in it
    const a = document.activeElement;
    if (a && a.tagName === 'INPUT' && rowsEl.contains(a)) return;
    const step = rules.correct || 1;
    const list = lastState && Array.isArray(lastState.players) ? lastState.players : [];
    const rows = list
      .map((p) => ({ p, pts: pointsOf(p.id) }))
      .sort((x, y) => y.pts - x.pts || x.p.slot - y.p.slot);
    rowsEl.innerHTML = rows.map(({ p, pts }) => {
      const c = (colorOverrides[p.id] || BZ.safeColor(p.color)).toLowerCase();
      return `
      <tr data-id="${esc(p.id)}">
        <td class="num"><input type="color" class="swatch" value="${esc(c)}" aria-label="Colour for ${esc(p.name)}"></td>
        <td class="${p.online ? '' : 'offline-name'}">${esc(p.name)}</td>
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
    record.points[id] = pointsOf(id) + (b.dataset.act === 'plus' ? step : -step);
    persist();
    renderRows();
  });
  rowsEl.addEventListener('change', (e) => {
    const input = e.target.closest('input');
    if (!input) return;
    const id = input.closest('tr').dataset.id;
    if (input.type === 'color') {
      const c = input.value.toLowerCase();
      if (!isHex(c)) return;
      colorOverrides[id] = c;
      store.set('colors.' + room, colorOverrides);
      publishColor(id, c);
      renderRows();
      return;
    }
    const v = Math.round(Number(input.value));
    if (Number.isFinite(v)) { record.points[id] = v; persist(); }
    renderRows();
  });

  scorePanel.querySelector('#scoreReset').onclick = () => {
    if (!confirm(`Reset every score in room ${room} to 0? This cannot be undone.`)) return;
    record.points = {};
    persist();
    renderRows();
  };

  // ---------- connection ----------
  showRules();
  showTimerInputs();
  showWrongMode();
  renderRows();
  showLive();
  client = BZ.connect({
    role: 'host-scores',
    onConnect: () => {
      client.subscribe(topic(room, 'state'), { qos: 1 });
      if (!fresh) publishScores();   // put this browser's totals back on the broker if they were lost
      publishTimer();
    },
  });
  client.on('message', (t, payload) => {
    if (t.endsWith('/state')) onState(BZ.cleanState(BZ.parse(payload)));
  });
})();
