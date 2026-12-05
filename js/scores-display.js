// Scores, studio display (version 4.1). Apple-style layout that scales to any screen size.
// display.js is not changed: its own layout is hidden with CSS. This file plays each player's chosen
// buzzer sound (a preset) in place of the standard buzz. A player's own uploaded recording still plays as before.
(function () {
  const { topic, esc } = BZ;
  const $ = (id) => document.getElementById(id);
  const room = BZ.cleanRoom(BZ.params.get('room')) || BZ.store.get('hostRoom', '');
  if (!room) return;   // no room: display.js shows its own message

  document.body.classList.add('studio-v4');
  const motionOff = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reduced = () => Boolean(motionOff && motionOff.matches);
  const fmt = (n) => Number(n).toLocaleString('en-US');
  const RING_R = 54;
  const RING_C = 2 * Math.PI * RING_R;
  const isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));

  // Colour per player: one chosen on the admin page or a phone wins over the one from the host.
  const overrides = {};
  const colorOf = (p) => (p && overrides[p.id]) || (p && p.color) || '#888888';

  // Plain check and cross, drawn with straight strokes (no font glyphs).
  const GLYPH = {
    ok: '<svg class="st-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    bad: '<svg class="st-glyph" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
  };

  // ---------- sound ----------
  let ctx = null;
  let sfxOn = false;
  function tone(freq, ms, type, gain, delay = 0) {
    if (!ctx) return;
    const t0 = ctx.currentTime + delay / 1000;
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    amp.gain.setValueAtTime(gain, t0);
    amp.gain.exponentialRampToValueAtTime(0.0001, t0 + ms / 1000);
    osc.connect(amp).connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + ms / 1000 + 0.02);
  }

  // Buzzer presets: the same sounds as the Buzzers game (index.html). Times are in seconds.
  function ptone(freq, start, dur, type = 'square', vol = 0.25, endFreq = null) {
    if (!ctx) return;
    const t = ctx.currentTime + start;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + dur + 0.05);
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

  const SFX = {
    points() { tone(988, 120, 'sine', 0.16); tone(1319, 260, 'sine', 0.16, 70); tone(1976, 320, 'sine', 0.05, 110); },
    boo() { tone(330, 170, 'square', 0.09); tone(247, 360, 'square', 0.09, 160); },
    tick() { tone(1200, 30, 'sine', 0.04); },
    tickUrgent() { tone(1500, 45, 'square', 0.07); },
    timeUp() { for (let i = 0; i < 3; i++) tone(880, 170, 'square', 0.12, i * 240); tone(660, 420, 'square', 0.12, 740); },
  };
  const play = (name) => { if (sfxOn && ctx) SFX[name](); };

  // display.js plays the standard buzz itself. Silence that one here: the preset below plays instead.
  BZ.sounds.buzz = () => {};
  const presetOf = {};   // player id -> preset key, from the sound/<id> topic
  const clips = {};      // slugs that have an uploaded recording (the voice/<slug> manifests)
  let lastBuzzKey = '';
  function playPreset(key, delayMs) {
    if (!sfxOn || !ctx) return;
    const fn = PRESETS[key] || PRESETS.buzz;
    setTimeout(fn, delayMs);
  }

  // ---------- layout ----------
  document.body.insertAdjacentHTML('beforeend', `
    <div class="studio" id="studio">
      <header class="st-top">
        <div class="st-join">
          <div class="st-qr" id="stQr"></div>
          <div class="st-join-text">
            <span class="st-eyebrow">Join at</span>
            <span class="st-addr" id="stAddr"></span>
            <span class="st-code" id="stCode"></span>
          </div>
        </div>
        <div class="st-meta">
          <span class="st-live" id="stConn">Connecting</span>
          <span class="st-live" id="stSound">Sound off</span>
          <span class="st-live" id="stCount">0 online</span>
          <button type="button" class="st-link" id="stHideTop">Hide</button>
        </div>
      </header>
      <button type="button" class="st-float" id="stShowTop" hidden>Join code</button>
      <main class="st-main">
        <section class="st-stage" id="stStage">
          <div class="st-hero" id="stHero"></div>
          <p class="st-queue" id="stQueue" hidden></p>
        </section>
        <aside class="st-board" id="stBoard">
          <div class="st-board-head"><span>Leaderboard</span><span id="stBoardCount"></span></div>
          <p class="st-empty" id="stEmpty"></p>
          <ol class="st-rows" id="stRows"></ol>
        </aside>
      </main>
    </div>`);

  const studioEl = $('studio');
  const stageEl = $('stStage');
  const heroEl = $('stHero');
  const queueEl = $('stQueue');
  const boardEl = $('stBoard');
  const rowsEl = $('stRows');
  const emptyEl = $('stEmpty');
  const countEl = $('stBoardCount');
  const connEl = $('stConn');
  const soundEl = $('stSound');
  const onlineEl = $('stCount');
  const floatBtn = $('stShowTop');

  const joinUrl = new URL('play.html', location.href);
  $('stAddr').textContent = joinUrl.host + joinUrl.pathname;
  $('stCode').textContent = room;
  BZ.renderQr($('stQr'), BZ.pageUrl('play.html', room));

  // Hide or show the top bar. Remembered on this screen. Also the H key.
  function setTopHidden(h) {
    studioEl.classList.toggle('top-hidden', h);
    floatBtn.hidden = !h;
    BZ.store.set('studioTopHidden', h);
  }
  $('stHideTop').onclick = () => setTopHidden(true);
  floatBtn.onclick = () => setTopHidden(false);
  document.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || String(e.key).toLowerCase() !== 'h') return;
    setTopHidden(!studioEl.classList.contains('top-hidden'));
  });
  setTopHidden(Boolean(BZ.store.get('studioTopHidden', false)));

  const gate = $('btnSound');
  if (gate) gate.addEventListener('click', () => {
    sfxOn = true;
    soundEl.textContent = 'Sound on';
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!ctx && AC) ctx = new AC();
    if (ctx && ctx.state === 'suspended') ctx.resume();
  });

  // ---------- state from the host ----------
  let state = null;          // last host state
  let players = null;        // null until the host's state arrives
  let points = {};
  let excluded = [];
  let result = null;
  let lastResultN = null;
  let heroDelta = null;      // points change for the player on the verdict
  let heroKeyShown = '';
  let scoresLive = false;    // false until the first totals arrive, so old totals do not animate
  let cfg = null;            // { seconds } from the admin, or null when the timer is off
  let timerKey = '';
  let timerT0 = 0;
  let lastSecond = null;
  let timeUpDone = false;
  let liveRing = null;       // countdown on screen: { fill, orb, center, sub, online }
  let raf = 0;

  const canBuzzCount = () => (players || []).filter((p) => p.online && !excluded.includes(p.id)).length;

  // ---------- the current moment ----------
  function heroKey(s) {
    if (!players) return 'wait';
    if (!players.length) return 'lobby';
    if (s.phase === 'armed') return `armed:${canBuzzCount()}`;
    if (s.phase === 'buzzed' && s.winner) return `buzz:${s.armId}:${s.winner}:${cfg ? 1 : 0}:${s.result ? 1 : 0}`;
    if (s.result) return `verdict:${s.result.n}`;
    return 'idle';
  }

  function renderHero() {
    const s = state || {};
    const key = heroKey(s);
    if (key === heroKeyShown) { updateHeroSub(); return; }
    heroKeyShown = key;
    liveRing = null;
    stageEl.style.removeProperty('--tint');
    const byId = (id) => (players || []).find((p) => p.id === id);
    const block = (kicker, extra, title, sub, color) =>
      `<div class="st-kicker">${esc(kicker)}</div>${extra}`
      + `<div class="st-title${color ? '' : ' plain'}"${color ? ` style="--c:${esc(color)}"` : ''}>${esc(title)}</div>`
      + `<div class="st-sub">${esc(sub)}</div>`;
    let tone = '';
    let html;

    if (!players) {
      html = block('Connecting', '', 'Waiting for host', 'Scan the code to join');
    } else if (!players.length) {
      html = block('Lobby', '', 'Scan to join', 'Players appear here as they join');
    } else if (s.phase === 'armed') {
      tone = 'armed';
      const n = canBuzzCount();
      html = block('Buzzers open', '', 'Buzz now', `${n} ${n === 1 ? 'player' : 'players'} can buzz`);
    } else if (s.phase === 'buzzed' && s.winner) {
      const w = byId(s.winner);
      const color = colorOf(w);
      tone = 'buzz';
      stageEl.style.setProperty('--tint', color);
      const passed = s.result && !s.result.ok;
      const orb = cfg
        ? `<div class="st-orb"><svg viewBox="0 0 120 120" aria-hidden="true">`
          + `<circle class="st-ring-track" cx="60" cy="60" r="${RING_R}"></circle>`
          + `<circle class="st-ring-fill" cx="60" cy="60" r="${RING_R}"></circle></svg>`
          + `<div class="st-center">${cfg.seconds}</div></div>`
        : '';
      html = block(passed ? 'Passed on' : 'Buzzed in', orb, w ? w.name : '?', w && !w.online ? 'Offline' : 'Answer now', color);
    } else if (s.result) {
      const ok = s.result.ok;
      tone = ok ? 'ok' : 'bad';
      const w = byId(s.result.id);
      html = `<div class="st-verdict ${ok ? 'ok' : 'bad'}">`
        + `<div class="st-mark">${ok ? GLYPH.ok : GLYPH.bad}</div>`
        + `<div class="st-word">${ok ? 'Correct' : 'Wrong'}</div></div>`
        + `<div class="st-title" style="--c:${esc(colorOf(w))}">${esc(w ? w.name : '?')}</div>`
        + `<div class="st-sub"></div>`;
    } else {
      html = block('Question', '', 'Get ready', 'The host opens the buzzers when the question is read');
    }

    stageEl.dataset.tone = tone;
    heroEl.innerHTML = html;
    if (key.startsWith('buzz:') && cfg) {
      const fill = heroEl.querySelector('.st-ring-fill');
      const w = byId(s.winner);
      if (fill) {
        fill.style.strokeDasharray = String(RING_C);
        fill.style.strokeDashoffset = '0';
        liveRing = {
          fill,
          orb: heroEl.querySelector('.st-orb'),
          center: heroEl.querySelector('.st-center'),
          sub: heroEl.querySelector('.st-sub'),
          online: Boolean(w && w.online),
        };
        startFrames();
      }
    }
    heroEl.classList.remove('enter');
    void heroEl.offsetWidth;   // restart the entrance animation
    heroEl.classList.add('enter');
    updateHeroSub();
  }

  // The line under a verdict: the points that changed, or a plain acceptance line until they arrive.
  function updateHeroSub() {
    const s = state;
    if (!s || !s.result || s.phase === 'armed' || s.phase === 'buzzed') return;
    const el = heroEl.querySelector('.st-sub');
    if (!el) return;
    if (heroDelta === null) el.textContent = s.result.ok ? 'Answer accepted' : 'Answer rejected';
    else el.textContent = `${heroDelta > 0 ? '+' : ''}${fmt(heroDelta)} points`;
  }

  // ---------- answer timer ----------
  // Runs on animation frames, so the ring moves smoothly. The seconds change on whole-second boundaries.
  // The ring is white, turns amber at 5 seconds and red at 3.
  function syncTimer(key) {
    if (key === timerKey) return;
    timerKey = key;
    timerT0 = performance.now();
    lastSecond = null;
    timeUpDone = false;
    if (key) startFrames();
    tickTimer();
  }

  function tickTimer() {
    if (!liveRing || !timerKey || !cfg) return;
    const total = cfg.seconds * 1000;
    const left = Math.max(0, total - (performance.now() - timerT0));
    const secs = Math.ceil(left / 1000);
    liveRing.fill.style.strokeDashoffset = String(RING_C * (1 - left / total));
    if (secs !== lastSecond) {
      lastSecond = secs;
      liveRing.center.textContent = String(secs);
      if (left > 0) play(secs <= 3 ? 'tickUrgent' : 'tick');   // a tick every second, sharper in the last three
    }
    liveRing.orb.classList.toggle('warn', left > 0 && secs <= 5);
    liveRing.orb.classList.toggle('low', left > 0 && secs <= 3);
    liveRing.orb.classList.toggle('over', left === 0);
    if (left === 0 && !timeUpDone) {
      timeUpDone = true;
      play('timeUp');
      if (liveRing.online) liveRing.sub.textContent = "Time's up";
    }
  }

  function frame() {
    raf = 0;
    tickTimer();
    if (liveRing && timerKey && cfg) raf = requestAnimationFrame(frame);
  }
  function startFrames() { if (!raf) raf = requestAnimationFrame(frame); }

  function onTimer(m) {
    cfg = m && Number(m.seconds) > 0 ? { seconds: Number(m.seconds) } : null;
    renderHero();
    if (timerKey) startFrames();
  }

  // ---------- leaderboard ----------
  const rowEls = new Map();

  function makeRow() {
    const li = document.createElement('li');
    li.className = 'st-row';
    li.innerHTML = '<span class="st-rank"></span><span class="st-marker"></span><span class="st-name"></span>'
      + '<span class="st-tick" aria-hidden="true"></span><span class="st-pts"><span class="st-num"></span></span>';
    return li;
  }

  // Counts a number to its new value. The shown value is kept on the element.
  function setNumber(el, to, animate) {
    const from = el.dataset.v === undefined ? null : Number(el.dataset.v);
    el.dataset.v = String(to);
    cancelAnimationFrame(el._raf || 0);
    if (!animate || from === null || from === to || reduced()) { el.textContent = fmt(to); return; }
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / 800);
      const e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmt(Math.round(from + (to - from) * e));
      if (k < 1) el._raf = requestAnimationFrame(step);
    };
    el._raf = requestAnimationFrame(step);
  }

  // The +points float beside the number. It is absolutely positioned, so the number never moves.
  function flashRow(row, change) {
    row.classList.remove('bump-up', 'bump-down');
    void row.offsetWidth;   // restart the row flash
    row.classList.add(change > 0 ? 'bump-up' : 'bump-down');
    const holder = row.querySelector('.st-pts');
    const old = holder.querySelector('.st-delta');
    if (old) old.remove();
    const d = document.createElement('em');
    d.className = 'st-delta' + (change < 0 ? ' down' : '');
    d.textContent = (change > 0 ? '+' : '') + fmt(change);
    holder.appendChild(d);
    setTimeout(() => d.remove(), 1700);
  }

  function renderBoard(animate) {
    if (!players) {
      for (const row of rowEls.values()) row.remove();
      rowEls.clear();
      rowsEl.hidden = true;
      emptyEl.hidden = false;
      emptyEl.textContent = 'Waiting for host';
      countEl.textContent = '';
      return;
    }
    const rows = players
      .map((p) => ({ p, pts: Number(points[p.id]) || 0 }))
      .sort((a, b) => b.pts - a.pts || a.p.slot - b.p.slot);
    rowsEl.hidden = rows.length === 0;
    emptyEl.hidden = rows.length > 0;
    emptyEl.textContent = 'No players yet';
    countEl.textContent = `${rows.length} ${rows.length === 1 ? 'player' : 'players'}`;
    boardEl.classList.toggle('dense', rows.length > 10);   // tighter rows when the board is full

    // Remember where each row was, so a reorder glides instead of jumping.
    const before = new Map();
    if (animate && !reduced()) for (const [id, row] of rowEls) before.set(id, row.getBoundingClientRect().top);

    const seen = new Set();
    rows.forEach(({ p, pts }, i) => {
      const rank = 1 + rows.filter((r) => r.pts > pts).length;
      let row = rowEls.get(p.id);
      if (!row) { row = makeRow(); rowEls.set(p.id, row); }
      seen.add(p.id);
      if (rowsEl.children[i] !== row) rowsEl.insertBefore(row, rowsEl.children[i] || null);

      const num = row.querySelector('.st-num');
      const prev = num.dataset.v === undefined ? null : Number(num.dataset.v);
      const changed = prev !== null && prev !== pts;
      setNumber(num, pts, animate && changed);
      if (animate && changed) {
        flashRow(row, pts - prev);
        if (result && result.id === p.id) { heroDelta = pts - prev; updateHeroSub(); }
      }

      row.classList.toggle('lead', rank === 1 && pts > 0);
      row.classList.toggle('offline', !p.online);
      row.style.setProperty('--c', colorOf(p));
      row.querySelector('.st-rank').textContent = String(rank);
      row.querySelector('.st-name').textContent = p.name;

      const tick = row.querySelector('.st-tick');
      let cls = '';
      let svg = '';
      if (result && result.id === p.id) { cls = result.ok ? 'ok' : 'bad'; svg = result.ok ? GLYPH.ok : GLYPH.bad; }
      else if (excluded.includes(p.id)) { cls = 'out'; svg = GLYPH.bad; }
      tick.className = 'st-tick' + (cls ? ' ' + cls : '');
      tick.innerHTML = svg;
    });

    for (const [id, row] of rowEls) {
      if (!seen.has(id)) { row.remove(); rowEls.delete(id); }
    }
    for (const [id, oldTop] of before) {
      const row = rowEls.get(id);
      if (!row) continue;
      const dy = oldTop - row.getBoundingClientRect().top;
      if (Math.abs(dy) < 1) continue;
      row.style.transition = 'none';
      row.style.transform = `translateY(${dy}px)`;
      void row.offsetWidth;
      row.style.transition = '';   // back to the stylesheet's transition
      row.style.transform = '';
    }
  }

  function renderQueue() {
    const s = state;
    const ids = s && s.phase === 'buzzed' && Array.isArray(s.queue) ? s.queue : [];
    const next = ids
      .filter((q) => q.id !== s.winner && !excluded.includes(q.id))
      .map((q) => (players || []).find((p) => p.id === q.id))
      .filter(Boolean);
    queueEl.hidden = next.length === 0;
    queueEl.innerHTML = next.length
      ? `<b>Next in line</b>${next.map((p) => esc(p.name)).join(', ')}`
      : '';
  }

  function renderCounts() {
    const list = players || [];
    onlineEl.textContent = `${list.filter((p) => p.online).length} online`;
  }

  // ---------- messages ----------
  function onState(s) {
    state = s;
    players = s && Array.isArray(s.players) ? s.players : null;
    excluded = s && Array.isArray(s.excluded) ? s.excluded : [];
    result = s && s.result ? s.result : null;
    if (result && result.n !== lastResultN) {
      if (lastResultN !== null) play(result.ok ? 'points' : 'boo');   // not on the first load
      heroDelta = null;
      lastResultN = result.n;
    }
    // A new buzz: play the winner's preset, unless they have an uploaded recording (display.js plays that).
    const buzzKey = s && s.phase === 'buzzed' && s.winner ? `${s.armId}:${s.winner}` : '';
    if (buzzKey && buzzKey !== lastBuzzKey) {
      const w = (players || []).find((p) => p.id === s.winner);
      const hasClip = Boolean(w && w.voice && clips[w.voice]);
      if (!hasClip) playPreset(presetOf[s.winner] || 'buzz', s.result && !s.result.ok ? 800 : 0);
    }
    lastBuzzKey = buzzKey;
    renderHero();
    syncTimer(buzzKey);
    renderBoard(false);
    renderQueue();
    renderCounts();
  }

  function onScores(m) {
    points = m && m.points && typeof m.points === 'object' ? m.points : {};
    renderBoard(scoresLive);
    scoresLive = true;
  }

  function onColor(id, payload) {
    const m = BZ.parse(payload);
    if (m && isHex(m.color)) overrides[id] = m.color.toLowerCase();
    else delete overrides[id];
    heroKeyShown = '';   // the moment may show this player's colour
    renderHero();
    renderBoard(false);
  }

  function onSound(id, payload) {
    const m = BZ.parse(payload);
    if (m && PRESETS[m.preset]) presetOf[id] = m.preset;
    else delete presetOf[id];
  }

  function onVoice(slug, payload) {
    if (BZ.parse(payload)) clips[slug] = true;
    else delete clips[slug];
  }

  const client = BZ.connect({
    role: 'display-studio',
    onStatus: (st) => {
      connEl.dataset.status = st;
      connEl.textContent = st === 'online' ? 'Live' : st === 'connecting' ? 'Connecting' : 'Offline';
    },
    onConnect: () => client.subscribe(
      [topic(room, 'state'), topic(room, 'scores'), topic(room, 'timer'), topic(room, 'colors/#'), topic(room, 'sound/#'), topic(room, 'voice/+')],
      { qos: 1 }
    ),
  });
  client.on('message', (t, payload) => {
    if (t.endsWith('/state')) onState(BZ.cleanState(BZ.parse(payload)));
    else if (t.endsWith('/scores')) onScores(BZ.parse(payload));
    else if (t.endsWith('/timer')) onTimer(BZ.parse(payload));
    else if (t.includes('/colors/')) onColor(t.split('/colors/')[1], payload);
    else if (t.includes('/sound/')) onSound(t.split('/sound/')[1], payload);
    else if (t.includes('/voice/')) onVoice(t.split('/voice/')[1], payload);
  });

  renderHero();
  renderBoard(false);
  renderQueue();
  renderCounts();
})();
