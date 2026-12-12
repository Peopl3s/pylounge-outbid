/* «Называй!» — аукцион слов. Одно устройство на всю компанию. */
(() => {
  'use strict';

  // ---------- хранилище ----------
  const LS_GAME = 'nazyvai:game:v1';
  const LS_PREFS = 'nazyvai:prefs:v1';

  function load(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(key));
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }
  function save(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* приватный режим — играем без сохранения */ }
  }

  // ---------- константы ----------
  const MAX_PLAYERS = 12;
  const MAX_BID = 99;
  const LEVELS = { 1: 'лёгкая', 2: 'средняя', 3: 'сложная' };
  const CUSTOM_CAT = { id: 'custom', name: 'Свои темы', icon: '✍️' };
  const END_OPTIONS = {
    simple: [3, 5, 7, 10],
    risk: [20, 30, 50, 80],
    rounds: [5, 10, 15, 20],
  };
  const DEFAULTS = {
    timer: 30,
    scoring: 'simple',
    endType: 'points',
    endValues: { simple: 5, risk: 30, rounds: 10 },
    bidding: 'turns',
    categories: CATEGORIES.filter((c) => c.on).map((c) => c.id),
    levels: [1, 2],
  };

  // ---------- состояние ----------
  const prefs = Object.assign(
    { names: ['', '', ''], sound: true, custom: '', settings: null },
    load(LS_PREFS, {}),
  );
  prefs.settings = normalizeSettings(prefs.settings);
  if (!Array.isArray(prefs.names) || prefs.names.length < 2) prefs.names = ['', '', ''];

  let game = load(LS_GAME, null);
  if (game && (!game.players || !game.round)) game = null;
  if (game && (game.phase === 'answer' || game.phase === 'countdown')) game.phase = 'ready';

  const ui = { screen: 'home', modal: null, count: 0 };
  const run = { raf: 0, interval: 0, deadline: 0, lastSec: -1, wake: null };

  function normalizeSettings(s) {
    const out = JSON.parse(JSON.stringify(DEFAULTS));
    if (!s || typeof s !== 'object') return out;
    if ([20, 30, 45, 60].includes(s.timer)) out.timer = s.timer;
    if (['simple', 'risk'].includes(s.scoring)) out.scoring = s.scoring;
    if (['points', 'rounds'].includes(s.endType)) out.endType = s.endType;
    if (['turns', 'voice'].includes(s.bidding)) out.bidding = s.bidding;
    for (const k of Object.keys(END_OPTIONS)) {
      if (s.endValues && END_OPTIONS[k].includes(s.endValues[k])) out.endValues[k] = s.endValues[k];
    }
    if (Array.isArray(s.categories)) {
      out.categories = s.categories.filter((id) => CATEGORIES.some((c) => c.id === id));
    }
    if (Array.isArray(s.levels)) {
      const lv = s.levels.filter((d) => LEVELS[d]);
      if (lv.length) out.levels = lv;
    }
    return out;
  }

  function persist() {
    save(LS_PREFS, prefs);
    if (!game) {
      try { localStorage.removeItem(LS_GAME); } catch (e) { /* noop */ }
      return;
    }
    const transient = game.phase === 'answer' || game.phase === 'countdown';
    save(LS_GAME, transient ? Object.assign({}, game, { phase: 'ready' }) : game);
  }

  // ---------- утилиты ----------
  const app = document.getElementById('app');
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

  function plural(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    if (a > 10 && a < 20) return many;
    if (b === 1) return one;
    if (b >= 2 && b <= 4) return few;
    return many;
  }
  const nVariants = (n) => `${n} ${plural(n, 'вариант', 'варианта', 'вариантов')}`;
  const nSeconds = (n) => `${n} ${plural(n, 'секунду', 'секунды', 'секунд')}`;
  const signed = (n) => (n > 0 ? `+${n}` : String(n).replace('-', '−'));

  function customTopics(text) {
    const seen = new Set();
    return String(text || '')
      .split('\n')
      .map((s) => s.trim().slice(0, 80))
      .filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
  }
  function buildDeck(settings, custom) {
    return TOPICS
      .filter((x) => settings.categories.includes(x.c) && settings.levels.includes(x.d))
      .concat(custom.map((t) => ({ t, c: 'custom', d: 0 })));
  }
  const topicKey = (x) => `${x.c}:${x.t}`;
  const catOf = (x) => CATEGORIES.find((c) => c.id === x.c) || CUSTOM_CAT;

  // ---------- звук, вибрация, экран ----------
  let actx = null;
  function tone(freq, dur, opts) {
    if (!prefs.sound) return;
    const o = Object.assign({ type: 'sine', vol: 0.2, at: 0 }, opts);
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === 'suspended') actx.resume();
      const osc = actx.createOscillator();
      const gain = actx.createGain();
      const t = actx.currentTime + o.at;
      osc.type = o.type;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(o.vol, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(gain).connect(actx.destination);
      osc.start(t);
      osc.stop(t + dur + 0.03);
    } catch (e) { /* звук не обязателен */ }
  }
  const sfx = {
    tap: () => tone(520, 0.05, { type: 'triangle', vol: 0.08 }),
    cd: () => tone(523, 0.14),
    go: () => tone(1046, 0.35),
    count: () => tone(784, 0.08, { type: 'triangle' }),
    tick: () => tone(988, 0.07, { type: 'square', vol: 0.08 }),
    win: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, { at: i * 0.11, type: 'triangle' })),
    lose: () => {
      tone(233, 0.35, { type: 'sawtooth', vol: 0.12 });
      tone(174, 0.6, { type: 'sawtooth', vol: 0.12, at: 0.28 });
    },
  };
  function buzz(pattern) {
    try { if (navigator.vibrate) navigator.vibrate(pattern); } catch (e) { /* noop */ }
  }
  async function wakeOn() {
    try {
      if (navigator.wakeLock) run.wake = await navigator.wakeLock.request('screen');
    } catch (e) { /* noop */ }
  }
  function wakeOff() {
    try { if (run.wake) run.wake.release(); } catch (e) { /* noop */ }
    run.wake = null;
  }

  // ---------- конфетти ----------
  const fx = document.getElementById('fx');
  const fxState = { parts: [], raf: 0 };
  function confetti(amount) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ctx = fx.getContext('2d');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    fx.width = innerWidth * dpr;
    fx.height = innerHeight * dpr;
    const colors = ['#ff6000', '#700294', '#eb5d41', '#ffffff', '#000000'];
    for (let i = 0; i < amount; i++) {
      fxState.parts.push({
        x: fx.width * (0.2 + Math.random() * 0.6),
        y: fx.height * 0.35,
        vx: (Math.random() - 0.5) * 22 * dpr,
        vy: (-8 - Math.random() * 16) * dpr,
        s: (6 + Math.random() * 8) * dpr,
        r: Math.random() * Math.PI,
        vr: (Math.random() - 0.5) * 0.4,
        c: colors[i % colors.length],
      });
    }
    if (fxState.raf) return;
    const step = () => {
      ctx.clearRect(0, 0, fx.width, fx.height);
      fxState.parts = fxState.parts.filter((p) => p.y < fx.height + 40);
      for (const p of fxState.parts) {
        p.vy += 0.55 * dpr;
        p.vx *= 0.99;
        p.x += p.vx;
        p.y += p.vy;
        p.r += p.vr;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.r);
        ctx.fillStyle = p.c;
        ctx.fillRect(-p.s / 2, -p.s / 3, p.s, p.s * 0.66);
        ctx.restore();
      }
      fxState.raf = fxState.parts.length ? requestAnimationFrame(step) : 0;
      if (!fxState.raf) ctx.clearRect(0, 0, fx.width, fx.height);
    };
    fxState.raf = requestAnimationFrame(step);
  }

  // ---------- логика игры ----------
  function drawTopic(excludeKey) {
    const g = game;
    const all = buildDeck(g.settings, g.custom);
    let pool = all.filter((x) => !g.used.includes(topicKey(x)));
    if (!pool.length) {
      g.used = [];
      pool = all.filter((x) => topicKey(x) !== excludeKey);
      if (!pool.length) pool = all;
    }
    const x = pool[Math.floor(Math.random() * pool.length)];
    g.used.push(topicKey(x));
    return x;
  }

  function resetBidding(r, n) {
    r.turn = r.starter;
    r.high = 0;
    r.highBy = -1;
    r.passed = new Array(n).fill(false);
    r.draft = 1;
    r.undo = [];
    r.winner = -1;
    r.bid = 0;
    r.count = 0;
    r.success = null;
  }

  function newRound() {
    const g = game;
    const n = g.players.length;
    g.roundNo += 1;
    g.round = { topic: drawTopic(), starter: (g.first + g.roundNo - 1) % n };
    resetBidding(g.round, n);
    g.phase = 'bidding';
  }

  function startGame() {
    const names = prefs.names.map((s, i) => String(s).trim().slice(0, 20) || `Игрок ${i + 1}`);
    game = {
      players: names.map((name) => ({ name, score: 0 })),
      settings: JSON.parse(JSON.stringify(prefs.settings)),
      custom: customTopics(prefs.custom),
      roundNo: 0,
      used: [],
      first: Math.floor(Math.random() * names.length),
      phase: 'bidding',
      round: null,
      over: false,
    };
    newRound();
    ui.screen = 'game';
  }

  function snapshotBid(r) {
    r.undo.push({ turn: r.turn, high: r.high, highBy: r.highBy, passed: r.passed.slice(), draft: r.draft });
    if (r.undo.length > 60) r.undo.shift();
  }
  function settleBidding() {
    const r = game.round;
    const n = game.players.length;
    const active = r.passed.filter((p) => !p).length;
    if (r.highBy >= 0 && active <= 1) {
      r.winner = r.highBy;
      r.bid = r.high;
      game.phase = 'ready';
      return;
    }
    let i = r.turn;
    do { i = (i + 1) % n; } while (r.passed[i]);
    r.turn = i;
    r.draft = Math.min(MAX_BID, r.high + 1);
  }

  function roundDeltas(success) {
    const g = game;
    const r = g.round;
    const d = new Array(g.players.length).fill(0);
    if (g.settings.scoring === 'simple') {
      if (success) d[r.winner] = 1;
      else d.forEach((_, i) => { if (i !== r.winner) d[i] = 1; });
    } else if (success) {
      d[r.winner] = r.bid;
    } else {
      d[r.winner] = -Math.ceil(r.bid / 2);
    }
    return d;
  }
  function gameEnds(scores) {
    const s = game.settings;
    if (s.endType === 'rounds') return game.roundNo >= s.endValues.rounds;
    return Math.max.apply(null, scores) >= s.endValues[s.scoring];
  }
  function goalText(s) {
    return s.endType === 'rounds'
      ? `Играем ${s.endValues.rounds} ${plural(s.endValues.rounds, 'раунд', 'раунда', 'раундов')}`
      : `Играем до ${s.endValues[s.scoring]} ${plural(s.endValues[s.scoring], 'очка', 'очков', 'очков')}`;
  }

  // ---------- таймер ответа ----------
  function stopRun() {
    cancelAnimationFrame(run.raf);
    clearInterval(run.interval);
    run.raf = 0;
    run.interval = 0;
    wakeOff();
    if (game && (game.phase === 'answer' || game.phase === 'countdown')) game.phase = 'ready';
  }

  function startCountdown() {
    ui.count = 3;
    game.phase = 'countdown';
    render();
    sfx.cd();
    wakeOn();
    run.interval = setInterval(() => {
      ui.count -= 1;
      if (ui.count <= 0) {
        clearInterval(run.interval);
        run.interval = 0;
        startAnswer();
      } else {
        render();
        sfx.cd();
      }
    }, 800);
  }

  function startAnswer() {
    const r = game.round;
    r.count = 0;
    game.phase = 'answer';
    render();
    sfx.go();
    buzz(120);
    run.deadline = performance.now() + game.settings.timer * 1000;
    run.lastSec = game.settings.timer;
    const ring = document.getElementById('ring');
    const num = document.getElementById('tnum');
    const box = document.getElementById('timer');
    const total = game.settings.timer * 1000;
    const C = 2 * Math.PI * 54;
    const loop = () => {
      const left = run.deadline - performance.now();
      if (left <= 0) {
        finishAnswer(false);
        return;
      }
      const sec = Math.ceil(left / 1000);
      ring.style.strokeDashoffset = String(C * (1 - left / total));
      if (sec !== run.lastSec) {
        run.lastSec = sec;
        num.textContent = String(sec);
        if (sec <= 5) {
          box.classList.add('hot');
          sfx.tick();
        }
      }
      run.raf = requestAnimationFrame(loop);
    };
    run.raf = requestAnimationFrame(loop);
  }

  function finishAnswer(success) {
    cancelAnimationFrame(run.raf);
    run.raf = 0;
    wakeOff();
    game.round.success = success;
    game.phase = 'result';
    persist();
    render();
    if (success) {
      sfx.win();
      buzz([60, 40, 60]);
      confetti(70);
    } else {
      sfx.lose();
      buzz(400);
    }
  }

  function addCount(delta) {
    if (!game || game.phase !== 'answer') return;
    const r = game.round;
    const next = Math.max(0, r.count + delta);
    if (next === r.count) return;
    r.count = next;
    const cnt = document.getElementById('cnt');
    const bar = document.getElementById('bar');
    if (cnt) {
      cnt.textContent = String(r.count);
      cnt.classList.remove('pop');
      void cnt.offsetWidth;
      cnt.classList.add('pop');
    }
    if (bar) bar.style.width = `${Math.min(100, (r.count / r.bid) * 100)}%`;
    if (delta > 0) {
      sfx.count();
      buzz(15);
      if (r.count >= r.bid) finishAnswer(true);
    }
  }

  // ---------- разметка ----------
  function topbar(inner) {
    return `
      <header class="topbar"><div class="wrap topbar-in">
        <button class="brand" data-act="home" aria-label="В меню">
          <img src="img/logo.png" alt="" width="34" height="34">
          <span>PyLounge</span>
        </button>
        <div class="topbar-right">${inner || ''}</div>
      </div></header>`;
  }
  const soundBtn = () =>
    `<button class="icon-btn" data-act="sound" aria-label="${prefs.sound ? 'Выключить звук' : 'Включить звук'}" title="Звук">${prefs.sound ? '🔊' : '🔇'}</button>`;

  function topicCard(x, opts) {
    const o = opts || {};
    const cat = catOf(x);
    const level = LEVELS[x.d] ? ` · ${LEVELS[x.d]}` : '';
    return `
      <section class="topic-card${o.compact ? ' compact' : ''}">
        <div class="topic-cat">${cat.icon} ${esc(cat.name)}${level}</div>
        <div class="topic-text">${esc(x.t)}</div>
        ${o.swap ? '<button class="swap" data-act="swap">↻ Другая тема</button>' : ''}
      </section>`;
  }

  function chips(key, options, current, cls) {
    return `<div class="chips ${cls || ''}">${options.map((o) => `
      <button class="chip${o.value === current ? ' on' : ''}" data-act="set" data-key="${key}" data-val="${o.value}" aria-pressed="${o.value === current}">
        ${o.label}${o.note ? `<small>${o.note}</small>` : ''}
      </button>`).join('')}</div>`;
  }

  function viewHome() {
    const canResume = game && !game.over;
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen home">
        <div class="hero">
          <img class="hero-logo" src="img/logo.png" alt="PyLounge" width="132" height="132">
          <div class="badge">аукцион слов</div>
          <h1 class="title">Называй!</h1>
          <p class="lead">Пообещай назвать больше всех слов на&nbsp;тему — и&nbsp;докажи это, пока тикает таймер.</p>
        </div>
        <div class="stack">
          ${canResume ? `<button class="btn primary" data-act="resume">Продолжить игру <small>раунд ${game.roundNo}</small></button>` : ''}
          <button class="btn ${canResume ? 'secondary' : 'primary'}" data-act="new">Новая игра</button>
          <button class="btn" data-act="rules">Правила</button>
        </div>
        <p class="foot">Один телефон или ноутбук на всю компанию · от 2 игроков или команд</p>
      </main>`;
  }

  function viewRules() {
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen">
        <h2 class="h">Правила</h2>
        <ol class="rules">
          <li><b>Тема.</b> На экране появляется тема раунда — например, «Виды сыра».</li>
          <li><b>Торги.</b> Игроки по очереди обещают, сколько вариантов назовут за отведённое время. Каждый либо повышает ставку, либо пасует. Спасовал — выбыл из торгов до конца раунда.</li>
          <li><b>«Называй!»</b> Когда ставку никто не перебил, её автор должен доказать слова делом.</li>
          <li><b>Ответ.</b> Запускается таймер. Отвечающий перечисляет варианты вслух, а сосед-судья жмёт «+1» за каждый подходящий. Повторы и однокоренные слова не считаются, спорные случаи решает компания.</li>
          <li><b>Итог.</b> Набрал свою ставку — она сыграла. Не успел — провал.</li>
        </ol>
        <h3 class="h3">Очки</h3>
        <div class="card">
          <p><b>Простой счёт.</b> Ставка сыграла — 1 очко отвечающему. Провал — по 1 очку всем остальным.</p>
          <p><b>Азартный счёт.</b> Ставка сыграла — столько очков, какой была ставка. Провал — минус половина ставки.</p>
        </div>
        <h3 class="h3">Советы</h3>
        <div class="card">
          <p>Играете командами — впишите названия команд вместо имён: торгуется капитан, отвечают все вместе.</p>
          <p>Если в компании торгуются быстро и шумно, включите в настройках торги вслух: приложение только спросит, кто победил и с какой ставкой.</p>
        </div>
        <button class="btn primary" data-act="new">Играть</button>
        <button class="btn" data-act="home">Назад</button>
      </main>`;
  }

  function viewSetup() {
    const s = prefs.settings;
    const custom = customTopics(prefs.custom);
    const deckSize = buildDeck(s, custom).length;
    const endKey = s.endType === 'rounds' ? 'rounds' : s.scoring;
    const names = prefs.names;
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen setup">
        <h2 class="h">Новая игра</h2>

        <section class="group">
          <h3 class="h3">Игроки <span class="muted">${names.length}</span></h3>
          <div class="names">
            ${names.map((n, i) => `
              <div class="name-row">
                <span class="num">${i + 1}</span>
                <input type="text" maxlength="20" autocomplete="off" enterkeyhint="next" data-name="${i}" value="${esc(n)}" placeholder="Игрок ${i + 1}" aria-label="Имя игрока ${i + 1}">
                <button class="icon-btn dark" data-act="removePlayer" data-i="${i}" aria-label="Убрать игрока ${i + 1}" ${names.length <= 2 ? 'disabled' : ''}>✕</button>
              </div>`).join('')}
          </div>
          <button class="btn small" data-act="addPlayer" ${names.length >= MAX_PLAYERS ? 'disabled' : ''}>+ Добавить игрока</button>
          <p class="hint">Можно играть командами — впишите их названия.</p>
        </section>

        <section class="group">
          <h3 class="h3">Время на ответ</h3>
          ${chips('timer', [20, 30, 45, 60].map((v) => ({ value: v, label: `${v} с` })), s.timer)}
        </section>

        <section class="group">
          <h3 class="h3">Подсчёт очков</h3>
          ${chips('scoring', [
            { value: 'simple', label: 'Простой', note: 'сыграла: +1 · провал: +1 остальным' },
            { value: 'risk', label: 'Азартный', note: 'сыграла: +ставка · провал: −половина' },
          ], s.scoring, 'wide')}
        </section>

        <section class="group">
          <h3 class="h3">Конец игры</h3>
          ${chips('endType', [
            { value: 'points', label: 'По очкам' },
            { value: 'rounds', label: 'По раундам' },
          ], s.endType)}
          ${chips(`endValues.${endKey}`, END_OPTIONS[endKey].map((v) => ({
            value: v,
            label: s.endType === 'rounds' ? `${v}` : `до ${v}`,
          })), s.endValues[endKey])}
        </section>

        <section class="group">
          <h3 class="h3">Торги</h3>
          ${chips('bidding', [
            { value: 'turns', label: 'По очереди', note: 'ставки и пасы отмечаем в приложении' },
            { value: 'voice', label: 'Вслух', note: 'отмечаем только победителя торгов' },
          ], s.bidding, 'wide')}
        </section>

        <section class="group">
          <h3 class="h3">Сложность тем</h3>
          <div class="chips">
            ${[1, 2, 3].map((d) => `<button class="chip${s.levels.includes(d) ? ' on' : ''}" data-act="toggle" data-key="levels" data-val="${d}" aria-pressed="${s.levels.includes(d)}">${['', 'Лёгкие', 'Средние', 'Сложные'][d]}</button>`).join('')}
          </div>
        </section>

        <section class="group">
          <h3 class="h3">Категории</h3>
          <div class="chips">
            ${CATEGORIES.map((c) => `<button class="chip${s.categories.includes(c.id) ? ' on' : ''}" data-act="toggle" data-key="categories" data-val="${c.id}" aria-pressed="${s.categories.includes(c.id)}">${c.icon} ${esc(c.name)}</button>`).join('')}
          </div>
        </section>

        <section class="group">
          <h3 class="h3">Свои темы <span class="muted">${custom.length || ''}</span></h3>
          <textarea data-custom rows="3" placeholder="Каждая тема с новой строки, например:&#10;Блюда нашей бабушки&#10;Шутки, которые повторяет Серёга">${esc(prefs.custom)}</textarea>
        </section>

        <div class="sticky-cta">
          <p class="deck" id="deck">${deckText(deckSize)}</p>
          <button class="btn primary" data-act="start" id="startBtn" ${deckSize ? '' : 'disabled'}>Начать игру</button>
        </div>
      </main>`;
  }
  function deckText(n) {
    return n
      ? `В колоде ${n} ${plural(n, 'тема', 'темы', 'тем')}`
      : 'В колоде пусто — выберите категории или добавьте свои темы';
  }

  function gameBar() {
    return topbar(`
      <span class="round-tag">Раунд ${game.roundNo}</span>
      <button class="icon-btn" data-act="scores" aria-label="Счёт" title="Счёт">🏆</button>
      ${soundBtn()}`);
  }

  function viewBidding() {
    const g = game;
    const r = g.round;
    const voice = g.settings.bidding === 'voice';
    const cur = g.players[r.turn];
    const canSwap = voice || r.high === 0;
    const head = `${gameBar()}<main class="wrap screen bidding">${topicCard(r.topic, { swap: canSwap })}`;

    if (voice) {
      return `${head}
        <p class="lead-sm">Торгуйтесь вслух: кто назовёт больше за ${nSeconds(g.settings.timer)}? Первое слово за игроком <b>${esc(g.players[r.starter].name)}</b>. Когда ставку никто не перебил — отметьте победителя.</p>
        <h3 class="h3">Кто победил в торгах</h3>
        <div class="chips">
          ${g.players.map((p, i) => `<button class="chip big${r.winner === i ? ' on' : ''}" data-act="voicePick" data-i="${i}" aria-pressed="${r.winner === i}">${esc(p.name)}</button>`).join('')}
        </div>
        <h3 class="h3">Ставка</h3>
        ${stepper(r.draft, 1)}
        <button class="btn primary" data-act="voiceGo" ${r.winner < 0 ? 'disabled' : ''}>Называй!</button>
      </main>`;
    }

    return `${head}
      <ul class="plist">
        ${g.players.map((p, i) => {
          const cls = [r.passed[i] ? 'passed' : '', i === r.turn ? 'turn' : '', i === r.highBy ? 'leader' : ''].join(' ');
          let tag = '';
          if (i === r.highBy) tag = `<span class="tag bid">${r.high}</span>`;
          else if (r.passed[i]) tag = '<span class="tag">пас</span>';
          else if (i === r.turn) tag = '<span class="tag now">ходит</span>';
          return `<li class="${cls}"><span class="pname">${esc(p.name)}</span>${tag}</li>`;
        }).join('')}
      </ul>
      <section class="panel">
        <div class="panel-title">${r.high ? `Ставка ${r.high}. Перебьёт ли <b>${esc(cur.name)}</b>?` : `Торги открывает <b>${esc(cur.name)}</b>`}</div>
        ${stepper(r.draft, r.high + 1)}
        <button class="btn primary" data-act="bid" ${r.high >= MAX_BID ? 'disabled' : ''}>Назову ${r.draft}</button>
        <div class="row">
          <button class="btn" data-act="pass" ${r.high === 0 ? 'disabled' : ''}>Пас</button>
          <button class="btn" data-act="undo" ${r.undo.length ? '' : 'disabled'}>↩ Отменить</button>
        </div>
      </section>
      ${r.high ? `<button class="btn secondary" data-act="callIt">Никто не перебивает — называй!</button>` : '<p class="hint center">Открывающий торги не может спасовать: минимум 1.</p>'}
    </main>`;
  }

  function stepper(value, min) {
    return `
      <div class="stepper">
        <button class="round-btn" data-act="step" data-d="-1" aria-label="Меньше" ${value <= min ? 'disabled' : ''}>−</button>
        <output class="step-val" aria-live="polite">${value}</output>
        <button class="round-btn" data-act="step" data-d="1" aria-label="Больше" ${value >= MAX_BID ? 'disabled' : ''}>+</button>
        <button class="round-btn wide" data-act="step" data-d="5" aria-label="Плюс пять" ${value + 5 > MAX_BID ? 'disabled' : ''}>+5</button>
      </div>`;
  }

  function viewReady() {
    const g = game;
    const r = g.round;
    const n = g.players.length;
    const judge = g.players[(r.winner + 1) % n];
    return `
      ${gameBar()}
      <main class="wrap screen ready">
        <div class="badge">называй!</div>
        <h2 class="who">${esc(g.players[r.winner].name)}</h2>
        <div class="bigbid">${r.bid}</div>
        <p class="bigbid-sub">${plural(r.bid, 'вариант', 'варианта', 'вариантов')} за ${nSeconds(g.settings.timer)}</p>
        ${topicCard(r.topic, { compact: true })}
        <p class="hint center">Считает <b>${esc(judge.name)}</b>: жмите «+1» за каждый подходящий ответ.</p>
        <button class="btn primary xl" data-act="go">Старт</button>
        <button class="btn" data-act="rebid">Переиграть торги</button>
      </main>`;
  }

  function viewCountdown() {
    return `
      <main class="countdown" aria-live="assertive">
        <div class="cd-topic">${esc(game.round.topic.t)}</div>
        <div class="cd-num">${ui.count}</div>
      </main>`;
  }

  function viewAnswer() {
    const g = game;
    const r = g.round;
    const C = (2 * Math.PI * 54).toFixed(2);
    return `
      <main class="wrap answer">
        <div class="answer-top">
          <div class="answer-topic">${esc(r.topic.t)}</div>
          <div class="answer-who">${esc(g.players[r.winner].name)} · ставка ${r.bid}</div>
        </div>
        <div class="answer-mid">
          <div class="timer" id="timer">
            <svg viewBox="0 0 120 120" aria-hidden="true">
              <circle class="track" cx="60" cy="60" r="54"/>
              <circle class="prog" id="ring" cx="60" cy="60" r="54" stroke-dasharray="${C}" stroke-dashoffset="0"/>
            </svg>
            <div class="timer-num" id="tnum">${g.settings.timer}</div>
          </div>
          <div class="counter"><span id="cnt">${r.count}</span><span class="of">из ${r.bid}</span></div>
        </div>
        <div class="bar"><i id="bar" style="width:${Math.min(100, (r.count / r.bid) * 100)}%"></i></div>
        <button class="tap" data-act="plus">+1<small>засчитать ответ</small></button>
        <div class="row">
          <button class="btn ghost" data-act="minus">−1 Отменить</button>
          <button class="btn ghost" data-act="giveup">Сдаюсь</button>
        </div>
      </main>`;
  }

  function scoreRows(scores, deltas) {
    const order = game.players.map((p, i) => i).sort((a, b) => scores[b] - scores[a] || a - b);
    return `<ul class="scores">${order.map((i) => {
      const place = 1 + scores.filter((s) => s > scores[i]).length;
      const d = deltas ? deltas[i] : 0;
      return `<li class="${place === 1 ? 'lead' : ''}">
        <span class="place">${place}</span>
        <span class="pname">${esc(game.players[i].name)}</span>
        ${d ? `<span class="delta ${d > 0 ? 'up' : 'down'}">${signed(d)}</span>` : ''}
        <span class="score">${String(scores[i]).replace('-', '−')}</span>
      </li>`;
    }).join('')}</ul>`;
  }

  function viewResult() {
    const g = game;
    const r = g.round;
    const ok = r.success;
    const d = roundDeltas(ok);
    const scores = g.players.map((p, i) => p.score + d[i]);
    const last = gameEnds(scores);
    return `
      ${gameBar()}
      <main class="wrap screen result ${ok ? 'ok' : 'fail'}">
        <div class="stamp">${ok ? 'Ставка сыграла!' : 'Ставка не сыграла'}</div>
        <h2 class="who">${esc(g.players[r.winner].name)}</h2>
        <p class="lead-sm center">${ok ? `Обещано ${r.bid} — названо ${r.count}.` : `Названо ${r.count} из ${r.bid}.`}<br>Тема: <b>${esc(r.topic.t)}</b></p>
        ${scoreRows(scores, d)}
        <p class="hint center">${esc(goalText(g.settings))}</p>
        <button class="btn primary" data-act="next">${last ? 'Итоги игры' : 'Следующий раунд'}</button>
        <button class="btn" data-act="flip">Судьи решили иначе: ${ok ? 'не засчитывать' : 'засчитать ставку'}</button>
      </main>`;
  }

  function viewFinal() {
    const g = game;
    const scores = g.players.map((p) => p.score);
    const top = Math.max.apply(null, scores);
    const winners = g.players.filter((p) => p.score === top).map((p) => p.name);
    return `
      ${topbar(soundBtn())}
      <main class="wrap screen final">
        <div class="badge">${winners.length > 1 ? 'ничья' : 'победа'}</div>
        <div class="crown" aria-hidden="true">👑</div>
        <h1 class="title sm">${winners.map(esc).join(' и ')}</h1>
        <p class="lead-sm center">${g.roundNo} ${plural(g.roundNo, 'раунд', 'раунда', 'раундов')} сыграно</p>
        ${scoreRows(scores)}
        <button class="btn primary" data-act="again">Ещё партию</button>
        <button class="btn" data-act="new">Изменить игроков и настройки</button>
      </main>`;
  }

  function viewModal() {
    if (ui.modal !== 'scores' || !game) return '';
    return `
      <div class="modal" data-act="closeModal">
        <div class="modal-card" role="dialog" aria-label="Счёт">
          <h3 class="h3">Счёт · раунд ${game.roundNo}</h3>
          ${scoreRows(game.players.map((p) => p.score))}
          <p class="hint center">${esc(goalText(game.settings))}</p>
          <button class="btn primary" data-act="closeModal">Играть дальше</button>
          <button class="btn" data-act="quit">Выйти в меню</button>
        </div>
      </div>`;
  }

  function render() {
    let html;
    let dark = false;
    if (ui.screen === 'game' && game) {
      const views = {
        bidding: viewBidding, ready: viewReady, countdown: viewCountdown,
        answer: viewAnswer, result: viewResult, final: viewFinal,
      };
      dark = game.phase === 'answer' || game.phase === 'countdown';
      html = (views[game.phase] || viewBidding)();
    } else if (ui.screen === 'setup') html = viewSetup();
    else if (ui.screen === 'rules') html = viewRules();
    else html = viewHome();
    document.body.classList.toggle('dark', dark);
    app.innerHTML = html + viewModal();
  }

  // ---------- действия ----------
  function go(screen) {
    stopRun();
    ui.screen = screen;
    ui.modal = null;
    persist();
    render();
    window.scrollTo(0, 0);
  }

  function setPath(obj, path, value) {
    const parts = path.split('.');
    let o = obj;
    for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
    o[parts[parts.length - 1]] = value;
  }

  const actions = {
    home: () => go('home'),
    rules: () => go('rules'),
    new: () => go('setup'),
    resume: () => go('game'),
    quit: () => go('home'),
    sound: () => {
      prefs.sound = !prefs.sound;
      persist();
      if (prefs.sound) sfx.count();
      if (game && game.phase === 'answer') return; // не перерисовываем экран с таймером
      render();
    },
    scores: () => { ui.modal = 'scores'; render(); },
    closeModal: (el, e) => {
      if (el.classList.contains('modal') && e.target !== el) return;
      ui.modal = null;
      render();
    },

    // настройка
    addPlayer: () => {
      if (prefs.names.length >= MAX_PLAYERS) return;
      prefs.names.push('');
      persist();
      render();
      const inputs = app.querySelectorAll('[data-name]');
      if (inputs.length) inputs[inputs.length - 1].focus();
    },
    removePlayer: (el) => {
      if (prefs.names.length <= 2) return;
      prefs.names.splice(Number(el.dataset.i), 1);
      persist();
      render();
    },
    set: (el) => {
      const raw = el.dataset.val;
      setPath(prefs.settings, el.dataset.key, /^\d+$/.test(raw) ? Number(raw) : raw);
      persist();
      render();
    },
    toggle: (el) => {
      const key = el.dataset.key;
      const raw = el.dataset.val;
      const val = /^\d+$/.test(raw) ? Number(raw) : raw;
      const list = prefs.settings[key];
      const at = list.indexOf(val);
      if (at >= 0) {
        if (key === 'levels' && list.length === 1) return; // хотя бы одна сложность
        list.splice(at, 1);
      } else {
        list.push(val);
      }
      persist();
      render();
    },
    start: () => {
      if (!buildDeck(prefs.settings, customTopics(prefs.custom)).length) return;
      sfx.tap();
      startGame();
      go('game');
    },

    // торги
    swap: () => {
      const r = game.round;
      r.topic = drawTopic(topicKey(r.topic));
      persist();
      render();
    },
    step: (el) => {
      const r = game.round;
      const min = game.settings.bidding === 'voice' ? 1 : r.high + 1;
      r.draft = Math.max(min, Math.min(MAX_BID, r.draft + Number(el.dataset.d)));
      sfx.tap();
      render();
    },
    bid: () => {
      const r = game.round;
      if (r.draft <= r.high) return;
      snapshotBid(r);
      r.high = r.draft;
      r.highBy = r.turn;
      settleBidding();
      persist();
      render();
    },
    pass: () => {
      const r = game.round;
      if (r.high === 0) return;
      snapshotBid(r);
      r.passed[r.turn] = true;
      settleBidding();
      persist();
      render();
    },
    undo: () => {
      const r = game.round;
      const prev = r.undo.pop();
      if (!prev) return;
      Object.assign(r, prev);
      persist();
      render();
    },
    callIt: () => {
      const r = game.round;
      if (r.highBy < 0) return;
      r.winner = r.highBy;
      r.bid = r.high;
      game.phase = 'ready';
      persist();
      render();
    },
    voicePick: (el) => {
      game.round.winner = Number(el.dataset.i);
      render();
    },
    voiceGo: () => {
      const r = game.round;
      if (r.winner < 0) return;
      r.bid = r.draft;
      game.phase = 'ready';
      persist();
      render();
    },
    rebid: () => {
      resetBidding(game.round, game.players.length);
      game.phase = 'bidding';
      persist();
      render();
    },

    // ответ
    go: () => startCountdown(),
    plus: () => addCount(1),
    minus: () => addCount(-1),
    giveup: () => { if (game.phase === 'answer') finishAnswer(false); },

    // итоги
    flip: () => {
      game.round.success = !game.round.success;
      persist();
      render();
    },
    next: () => {
      const g = game;
      if (g.phase !== 'result') return;
      const d = roundDeltas(g.round.success);
      g.players.forEach((p, i) => { p.score += d[i]; });
      if (gameEnds(g.players.map((p) => p.score))) {
        g.phase = 'final';
        g.over = true;
        persist();
        render();
        window.scrollTo(0, 0);
        sfx.win();
        confetti(160);
      } else {
        newRound();
        persist();
        render();
        window.scrollTo(0, 0);
      }
    },
    again: () => {
      prefs.names = game.players.map((p) => p.name);
      prefs.settings = normalizeSettings(game.settings);
      startGame();
      go('game');
    },
  };

  app.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el || el.disabled) return;
    const fn = actions[el.dataset.act];
    if (fn) fn(el, e);
  });

  app.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.name !== undefined) {
      prefs.names[Number(t.dataset.name)] = t.value;
      save(LS_PREFS, prefs);
    } else if (t.dataset.custom !== undefined) {
      prefs.custom = t.value.slice(0, 5000);
      save(LS_PREFS, prefs);
      const n = buildDeck(prefs.settings, customTopics(prefs.custom)).length;
      const deck = document.getElementById('deck');
      const btn = document.getElementById('startBtn');
      if (deck) deck.textContent = deckText(n);
      if (btn) btn.disabled = !n;
    }
  });

  app.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.name !== undefined) {
      const inputs = Array.from(app.querySelectorAll('[data-name]'));
      const next = inputs[inputs.indexOf(e.target) + 1];
      if (next) next.focus();
      else e.target.blur();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (!game || ui.screen !== 'game' || game.phase !== 'answer') return;
    if (e.target.closest && e.target.closest('button')) return; // кнопка в фокусе сработает сама
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat) addCount(1);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      addCount(-1);
    }
  });

  render();
})();
