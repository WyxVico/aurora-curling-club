// Aurora Curling Club — an original top-down curling game.
// 8-end tournament vs a 3-rival AI ladder, local 2P, and 6 training challenges.
// Real sheet physics: friction, curl from rotation, elastic stone collisions,
// sweeping that cuts friction, free-guard-zone protection, hammer rotation.
// Every delivery gets a live shot-rock tracker: speed, distance to the button,
// a projected trajectory + predicted stop, and the shot's live status.
'use strict';

const W = 1280, H = 800;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');

// ---- sheet geometry (top-down, hack left, house right) ----
const SHEET = { x: 56, y: 158, w: 1168, h: 532 };
const CY = SHEET.y + SHEET.h / 2;               // centre line y = 424
const HACK = { x: 150, y: CY };
const TEE = { x: 1018, y: CY };
const HOUSE_R = [152, 102, 52];                  // 12ft / 8ft / 4ft rings
const BUTTON_R = 17;
const HOG_X = 392;                               // hog line
const BACK_X = TEE.x + HOUSE_R[0] + 14;          // back line
const STONE_R = 17;
const FRICTION = 54;                             // px/s^2 deceleration
const SWEEP_FRICTION = 30;                       // while sweeping
const STONES_PER_END = 8;
const ENDS = 8;
const PX_PER_M = 83;                             // 12ft house = 304px ≈ 3.66m, for tracker readouts

const TEAMS = [
  { id: 0, name: 'RED', color: '#e5322d', dark: '#8f1410', light: '#ff8a80' },
  { id: 1, name: 'YELLOW', color: '#f7b500', dark: '#96690a', light: '#ffe082' },
];
const RIVALS = [
  { stage: 'LEAGUE', name: 'Milo Frost', title: 'Club rookie', skill: 0.45, color: '#7fd4ff' },
  { stage: 'SEMI-FINAL', name: 'Sana Glacier', title: 'Regional skip', skill: 0.72, color: '#b39dff' },
  { stage: 'FINAL', name: 'Viktor Aurora', title: 'Reigning champion', skill: 0.93, color: '#ffd54f' },
];
const CHALLENGES = [
  { name: 'Button Draw', goal: 'Stop closest to the button', setup: [] },
  { name: 'Guard Wall', goal: 'Draw behind the guard, into the house', setup: [{ t: 0, x: 760, y: CY }] },
  { name: 'Takeout', goal: 'Knock the yellow counter out of the house', setup: [{ t: 1, x: TEE.x - 8, y: CY - 6 }] },
  { name: 'Freeze', goal: 'Stop touching the yellow stone', setup: [{ t: 1, x: TEE.x - 30, y: CY + 34 }] },
  { name: 'Double Trouble', goal: 'Remove BOTH yellow stones', setup: [{ t: 1, x: TEE.x - 4, y: CY - 20 }, { t: 1, x: TEE.x + 26, y: CY + 22 }] },
  { name: 'The Long Curl', goal: 'Curl around the guard onto the button', setup: [{ t: 1, x: 800, y: CY }, { t: 1, x: 880, y: CY - 8 }] },
];

// ---- deterministic pebble speckle ----
let seed = 1234567;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pebbles = Array.from({ length: 900 }, () => ({ x: SHEET.x + rnd() * SHEET.w, y: SHEET.y + rnd() * SHEET.h, r: 0.8 + rnd() * 1.6, a: 0.05 + rnd() * 0.13 }));

// ---- audio (WebAudio, all synthesized) ----
let AC = null, muted = false, slideGain = null;
function audio() {
  if (!AC) {
    try {
      AC = new (window.AudioContext || window.webkitAudioContext)();
      const len = AC.sampleRate * 1.2, buf = AC.createBuffer(1, len, AC.sampleRate), d = buf.getChannelData(0);
      let last = 0;
      for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = (last + 0.04 * w) / 1.04; d[i] = last * 2.4; }
      const src = AC.createBufferSource(); src.buffer = buf; src.loop = true;
      const f = AC.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 900; f.Q.value = 0.6;
      slideGain = AC.createGain(); slideGain.gain.value = 0;
      src.connect(f).connect(slideGain).connect(AC.destination); src.start();
    } catch (e) { AC = null; }
  }
  if (AC && AC.state === 'suspended') AC.resume();
  return AC;
}
function tone(freq, dur, type = 'sine', vol = 0.16, when = 0) {
  if (muted || !audio()) return;
  const t = AC.currentTime + when, o = AC.createOscillator(), g = AC.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(AC.destination); o.start(t); o.stop(t + dur);
}
function clack(vol) { tone(1900 + Math.random() * 500, 0.07, 'triangle', Math.min(0.3, vol)); tone(320, 0.09, 'sine', Math.min(0.22, vol * 0.8)); }
const sfx = {
  click: () => tone(660, 0.06, 'triangle', 0.1),
  lock: () => tone(880, 0.08, 'triangle', 0.13),
  throwStone: () => { tone(240, 0.18, 'sine', 0.14); },
  score: () => { tone(784, 0.16, 'triangle', 0.16); tone(1046, 0.22, 'triangle', 0.16, 0.13); },
  champion: () => [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, 0.3, 'triangle', 0.16, i * 0.15)),
};

// ---- game state ----
const G = {
  screen: 'menu',           // menu | play | endScore | champion
  mode: 'tournament',       // tournament | versus | training
  rival: 0,                 // ladder index
  end: 1, hammer: 1,        // team with last stone
  score: [0, 0], endScores: [], // per end [r, y]
  stones: [],               // {team,x,y,vx,vy,spin,moving,dead,id}
  thrown: [0, 0],           // stones thrown this end per team
  turn: 0,                  // team to throw
  phase: 'aim',             // aim | power | spin | sliding | aiWait | settle
  aimAngle: 0, power: 0, powerDir: 1, spinChoice: 1,
  sweep: 0,                 // 0..1 current sweeping intensity
  sweepTrail: [],           // {x,y,a}
  message: '', messageT: 0,
  aiTimer: 0, paused: false,
  challenge: 0, challengeScore: 0, challengeThrows: 0, challengeBest: 0,
  lastEnd: null,            // {scorer, points}
  fgzSnapshot: null, deliveredId: -1, deliveredCount: 0,
  time: 0, mouse: { x: TEE.x, y: CY, down: false, speed: 0 },
  winner: -1,
};
let stoneId = 0;

function teamName(t) {
  if (G.mode === 'tournament') return t === 0 ? 'YOU · RED' : RIVALS[G.rival].name.split(' ')[0].toUpperCase() + ' · YELLOW';
  if (G.mode === 'training') return t === 0 ? 'YOU · RED' : 'TARGET · YELLOW';
  return t === 0 ? 'PLAYER 1 · RED' : 'PLAYER 2 · YELLOW';
}
function isHumanTurn() {
  if (G.mode === 'versus' || G.mode === 'training') return true;
  return G.turn === 0;
}
function say(msg, secs = 2.6) { G.message = msg; G.messageT = secs; statusEl.textContent = msg; }

function newStone(team, x, y) {
  return { id: stoneId++, team, x, y, vx: 0, vy: 0, spin: 0, rot: Math.random() * 6.28, dead: false };
}

function startMatch(mode, rival = 0) {
  G.mode = mode; G.rival = rival;
  G.score = [0, 0]; G.endScores = []; G.end = 1; G.winner = -1;
  G.hammer = mode === 'tournament' ? 0 : (Math.random() < 0.5 ? 0 : 1); // you start with hammer vs AI
  if (mode === 'training') { G.challenge = 0; G.challengeScore = 0; startChallenge(); return; }
  startEnd();
  say(mode === 'tournament'
    ? `${RIVALS[rival].stage} vs ${RIVALS[rival].name} — 8 ends, you have the hammer`
    : 'Local 2P — 8 ends. Red throws first this end… actually hammer throws last!');
}
function startEnd() {
  G.stones = []; G.thrown = [0, 0]; G.deliveredCount = 0;
  G.turn = 1 - G.hammer;                    // non-hammer throws first
  G.phase = isHumanTurn() ? 'aim' : 'aiWait';
  G.aiTimer = 1.1; G.aimAngle = 0; G.spinChoice = 1; G.sweepTrail = [];
  G.screen = 'play'; G.lastEnd = null;
}
function startChallenge() {
  const c = CHALLENGES[G.challenge];
  G.stones = c.setup.map(s => newStone(s.t, s.x, s.y));
  G.thrown = [0, 0]; G.turn = 0; G.phase = 'aim'; G.aimAngle = 0; G.spinChoice = 1;
  G.challengeThrows = 0; G.screen = 'play'; G.sweepTrail = []; G.deliveredCount = 0;
  say(`Challenge ${G.challenge + 1}/6 — ${c.name}: ${c.goal} (2 throws)`, 3.4);
}

// ---- delivery ----
function deliver(team, angle, speed, spin) {
  // free-guard-zone snapshot: opponent guards before the 6th stone of the end
  G.fgzSnapshot = G.stones.filter(s => !s.dead).map(s => ({ id: s.id, x: s.x, y: s.y, team: s.team }));
  const st = newStone(team, HACK.x, HACK.y);
  st.vx = Math.cos(angle) * speed; st.vy = Math.sin(angle) * speed; st.spin = spin;
  G.stones.push(st);
  G.deliveredId = st.id; G.deliveredCount++;
  G.thrown[team]++;
  G.phase = 'sliding'; G.sweep = 0;
  sfx.throwStone();
}
function anyMoving() { return G.stones.some(s => !s.dead && (s.vx !== 0 || s.vy !== 0)); }
function fastestOf(team) {
  let best = null, bs = 0;
  for (const s of G.stones) {
    if (s.dead || s.team !== team) continue;
    const sp = Math.hypot(s.vx, s.vy);
    if (sp > bs) { bs = sp; best = s; }
  }
  return best;
}

// ---- physics step ----
function stepPhysics(dt) {
  const sweeping = G.sweep > 0.25 && G.phase === 'sliding';
  for (const s of G.stones) {
    if (s.dead) continue;
    const sp = Math.hypot(s.vx, s.vy);
    if (sp === 0) continue;
    // curl: lateral acceleration, stronger as the stone slows (real curling behaviour)
    if (s.spin !== 0) {
      const curlA = s.spin * 9.5 * Math.min(1, 130 / Math.max(sp, 40));
      const px = -s.vy / sp, py = s.vx / sp;   // perpendicular (spin +1 curls toward +y/down)
      s.vx += px * curlA * dt; s.vy += py * curlA * dt;
      s.rot += s.spin * dt * 1.6;
    }
    const dec = (sweeping && s.team === G.turn) ? SWEEP_FRICTION : FRICTION;
    const nsp = Math.max(0, sp - dec * dt);
    if (nsp === 0) { s.vx = 0; s.vy = 0; }
    else { const k = nsp / sp; s.vx *= k; s.vy *= k; }
    s.x += s.vx * dt; s.y += s.vy * dt;
    // out of play: sides, back line
    if (s.y < SHEET.y + 4 || s.y > SHEET.y + SHEET.h - 4 || s.x > BACK_X + STONE_R) {
      s.dead = true; s.vx = 0; s.vy = 0;
      if (s.id === G.deliveredId) say('Through the house — out of play!', 1.8);
    }
  }
  // elastic collisions (equal mass)
  const live = G.stones.filter(s => !s.dead);
  for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
    const a = live[i], b = live[j];
    let dx = b.x - a.x, dy = b.y - a.y;
    const d2 = dx * dx + dy * dy, min = STONE_R * 2;
    if (d2 >= min * min || d2 === 0) continue;
    const d = Math.sqrt(d2); dx /= d; dy /= d;
    const overlap = (min - d) / 2;
    a.x -= dx * overlap; a.y -= dy * overlap;
    b.x += dx * overlap; b.y += dy * overlap;
    const rel = (b.vx - a.vx) * dx + (b.vy - a.vy) * dy;
    if (rel < 0) {
      const imp = -rel * 0.96;                 // near-elastic granite
      a.vx -= imp * dx; a.vy -= imp * dy;
      b.vx += imp * dx; b.vy += imp * dy;
      // spin transfer: struck stone picks up a whisper of rotation
      b.spin += a.spin * 0.25; a.spin *= 0.7;
      if (Math.abs(rel) > 26) clack(Math.abs(rel) / 700);
    }
  }
}

// ---- rules after stones settle ----
function distToTee(s) { return Math.hypot(s.x - TEE.x, s.y - TEE.y); }
function inHouse(s) { return !s.dead && distToTee(s) <= HOUSE_R[0] + STONE_R * 0.4; }
function inFGZ(s) { return !s.dead && s.x > HOG_X && distToTee(s) > HOUSE_R[0] && Math.abs(s.y - CY) < HOUSE_R[0] + 30 && s.x < TEE.x; }

function settleDelivery() {
  const delivered = G.stones.find(s => s.id === G.deliveredId);
  // hog-line violation: delivered stone must cross the hog line (or touch a stone in play)
  if (delivered && !delivered.dead && delivered.x < HOG_X && G.mode !== 'training') {
    delivered.dead = true;
    say('Hogged! Stone never crossed the hog line — removed.', 2.4);
  }
  // free guard zone: before the 6th stone of the end, opponent guards may not be removed
  if (G.mode !== 'training' && G.deliveredCount <= 5 && G.fgzSnapshot) {
    let violation = null;
    for (const snap of G.fgzSnapshot) {
      if (snap.team === G.turn) continue;
      const wasGuard = snap.x > HOG_X && Math.hypot(snap.x - TEE.x, snap.y - CY) > HOUSE_R[0] && snap.x < TEE.x;
      if (!wasGuard) continue;
      const now = G.stones.find(s => s.id === snap.id);
      if (now && now.dead) { violation = { snap, now }; break; }
    }
    if (violation) {
      violation.now.dead = false; violation.now.x = violation.snap.x; violation.now.y = violation.snap.y;
      violation.now.vx = 0; violation.now.vy = 0;
      if (delivered) delivered.dead = true;
      say('Free guard zone! Guard restored, delivered stone removed.', 2.8);
    }
  }
  G.fgzSnapshot = null;
  if (G.mode === 'training') return settleChallenge();
  // next throw or end scoring
  if (G.thrown[0] >= STONES_PER_END && G.thrown[1] >= STONES_PER_END) return scoreEnd();
  G.turn = 1 - G.turn;
  // skip a team that is out of stones (can happen only at the very end, kept for safety)
  if (G.thrown[G.turn] >= STONES_PER_END) G.turn = 1 - G.turn;
  G.phase = isHumanTurn() ? 'aim' : 'aiWait';
  G.aiTimer = 1.0; G.aimAngle = 0;
  const left = STONES_PER_END - G.thrown[G.turn];
  say(`${teamName(G.turn)} to throw — ${left} stone${left === 1 ? '' : 's'} left${left === 1 && G.turn === G.hammer ? ' · HAMMER 🔨' : ''}`, 1.7);
}

function scoreEnd() {
  const inH = G.stones.filter(inHouse).sort((a, b) => distToTee(a) - distToTee(b));
  let scorer = -1, points = 0;
  if (inH.length) {
    scorer = inH[0].team;
    for (const s of inH) { if (s.team === scorer) points++; else break; }
  }
  G.lastEnd = { scorer, points };
  G.endScores.push([scorer === 0 ? points : 0, scorer === 1 ? points : 0]);
  if (scorer >= 0) G.score[scorer] += points;
  // hammer: team that did NOT score gets it; blank end keeps hammer
  if (scorer >= 0) G.hammer = 1 - scorer;
  G.screen = 'endScore';
  if (points > 0) sfx.score();
  say(points === 0 ? `End ${G.end} blanked — hammer stays` : `${teamName(scorer)} scores ${points} in end ${G.end}`, 3);
}
function nextAfterEnd() {
  const tied = G.score[0] === G.score[1];
  if (G.end >= ENDS && !tied) {
    G.winner = G.score[0] > G.score[1] ? 0 : 1;
    G.screen = 'champion';
    if (G.mode !== 'tournament' || G.winner === 0) sfx.champion();
    return;
  }
  G.end++;
  startEnd();
  say(G.end > ENDS ? `Extra end! Tied ${G.score[0]}–${G.score[1]} — winner takes it` : `End ${G.end} of ${ENDS} — ${teamName(G.hammer)} has the hammer 🔨`, 2.6);
}
function settleChallenge() {
  G.challengeThrows++;
  const c = CHALLENGES[G.challenge];
  const mine = G.stones.filter(s => s.team === 0 && !s.dead);
  const yellows = G.stones.filter(s => s.team === 1 && !s.dead);
  let pts = 0, note = '';
  if (G.challenge === 2 || G.challenge === 4) {           // takeouts
    const removed = c.setup.length - yellows.filter(inHouse).length;
    pts = removed * 50; note = removed ? `${removed} yellow stone${removed > 1 ? 's' : ''} removed!` : 'Yellow still counting…';
    if (mine.some(inHouse)) { pts += 25; note += ' Shooter stayed +25'; }
  } else if (G.challenge === 3) {                          // freeze
    const y = yellows[0];
    const d = mine.length && y ? Math.min(...mine.map(s => Math.hypot(s.x - y.x, s.y - y.y))) : 999;
    pts = Math.max(0, Math.round(100 - Math.max(0, d - STONE_R * 2) * 1.2));
    note = d <= STONE_R * 2 + 6 ? 'Frozen on! Beautiful.' : `Gap of ${Math.round(d - STONE_R * 2)}px`;
  } else {                                                 // draws
    const d = mine.length ? Math.min(...mine.map(distToTee)) : 999;
    pts = d <= HOUSE_R[0] ? Math.max(10, Math.round(100 - d * 0.55)) : 0;
    note = d <= BUTTON_R + STONE_R ? 'ON THE BUTTON! 🎯' : d <= HOUSE_R[0] ? `${Math.round(d)}px from the button` : 'Not in the house';
  }
  if (G.challengeThrows >= 2 || pts >= 95) {
    G.challengeScore += pts;
    G.screen = 'endScore';
    G.lastEnd = { scorer: 0, points: pts, note, challenge: true };
    say(`${c.name}: ${pts} pts — ${note}`, 3.2);
  } else {
    G.phase = 'aim'; G.aimAngle = 0;
    say(`${note} — one throw left, beat ${pts} pts`, 2.6);
    G.challengeBest = pts;
  }
}
function nextAfterChallenge() {
  if (G.challenge >= CHALLENGES.length - 1) {
    G.winner = 0; G.screen = 'champion'; sfx.champion(); return;
  }
  G.challenge++; startChallenge();
}

// ---- AI skip brain ----
function gauss() { return (Math.random() + Math.random() + Math.random() - 1.5) / 1.5; }
function aiThrow() {
  const skill = G.mode === 'tournament' ? RIVALS[G.rival].skill : 0.7;
  const me = G.turn, opp = 1 - me;
  const inH = G.stones.filter(inHouse).sort((a, b) => distToTee(a) - distToTee(b));
  const counting = inH.length && inH[0].team === opp ? inH[0] : null;
  const myBest = inH.find(s => s.team === me);
  const stonesLeft = STONES_PER_END - G.thrown[me];
  const guards = G.stones.filter(s => !s.dead && s.team === opp && inFGZ(s));
  let target, residual = 0, kind = 'draw';
  const wantTakeout = counting && (stonesLeft <= 3 || Math.random() < 0.35 + skill * 0.4) && G.deliveredCount > 5;
  if (wantTakeout) { target = { x: counting.x, y: counting.y }; residual = 190 + skill * 90; kind = 'takeout'; }
  else if (myBest && stonesLeft > 2 && Math.random() < 0.4 && !guards.length) {
    target = { x: TEE.x - HOUSE_R[0] - 70, y: myBest.y }; kind = 'guard';
  } else {
    // draw: button, offset away from existing stones a touch
    const off = (Math.random() - 0.5) * 40;
    target = { x: TEE.x + (Math.random() - 0.5) * 30, y: CY + off };
    if (counting) target = { x: counting.x - 6, y: counting.y + (counting.y > CY ? -34 : 34) };
  }
  const spin = Math.random() < 0.5 ? 1 : -1;
  // aim off by expected curl (~34px at draw weight), then add skill error
  const dist = Math.hypot(target.x - HACK.x, target.y - HACK.y);
  const speedForDist = Math.sqrt(2 * FRICTION * dist + residual * residual);
  const curlOffset = kind === 'takeout' ? 10 : 34;
  const aimY = target.y - spin * curlOffset;
  let angle = Math.atan2(aimY - HACK.y, target.x - HACK.x);
  angle += gauss() * (0.016 - skill * 0.012);
  const speed = speedForDist * (1 + gauss() * (0.045 - skill * 0.033));
  say(`${teamName(me)} calls a ${kind}…`, 1.4);
  deliver(me, angle, speed, spin);
}

// ---- input ----
function toGame(e) {
  const r = canvas.getBoundingClientRect();
  const scale = Math.min(r.width / W, r.height / H);
  const ox = (r.width - W * scale) / 2, oy = (r.height - H * scale) / 2;
  return { x: (e.clientX - r.left - ox) / scale, y: (e.clientY - r.top - oy) / scale };
}
const buttons = [];   // rebuilt each frame: {x,y,w,h,label,action,primary}
function addButton(x, y, w, h, label, action, primary = false) { buttons.push({ x, y, w, h, label, action, primary }); }

canvas.addEventListener('pointermove', e => {
  const p = toGame(e);
  const dx = p.x - G.mouse.x, dy = p.y - G.mouse.y;
  G.mouse.speed = Math.min(1, Math.hypot(dx, dy) / 46);
  G.mouse.x = p.x; G.mouse.y = p.y;
  if (G.screen === 'play' && G.phase === 'aim' && isHumanTurn()) {
    G.aimAngle = Math.max(-0.14, Math.min(0.14, Math.atan2(p.y - HACK.y, Math.max(120, p.x - HACK.x))));
  }
});
canvas.addEventListener('pointerdown', e => {
  audio();
  const p = toGame(e); G.mouse.down = true; G.mouse.x = p.x; G.mouse.y = p.y;
  for (const b of buttons) {
    if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) { sfx.click(); b.action(); return; }
  }
  advanceShot();
});
window.addEventListener('pointerup', () => { G.mouse.down = false; });
function advanceShot() {
  if (G.screen !== 'play' || G.paused || !isHumanTurn()) return;
  if (G.phase === 'aim') { G.phase = 'power'; G.power = 0; G.powerDir = 1; sfx.lock(); }
  else if (G.phase === 'power') { G.phase = 'spin'; sfx.lock(); }
  else if (G.phase === 'spin') {
    const speed = 185 + G.power * 300;         // power 0..1 -> 185..485 px/s
    deliver(G.turn, G.aimAngle, speed, G.spinChoice);
  }
}
window.addEventListener('keydown', e => {
  audio();
  const k = e.key.toLowerCase();
  if (k === 'm') { muted = !muted; say(muted ? 'Sound off' : 'Sound on', 1.2); }
  if (k === 'p' && G.screen === 'play') { G.paused = !G.paused; say(G.paused ? 'Paused — P to resume' : 'Resumed', 1.2); }
  if (k === 'escape') { G.screen = 'menu'; G.paused = false; }
  if (G.screen === 'play' && isHumanTurn() && !G.paused) {
    if (G.phase === 'aim' && (k === 'arrowleft' || k === 'a')) G.aimAngle = Math.max(-0.14, G.aimAngle - 0.004);
    if (G.phase === 'aim' && (k === 'arrowright' || k === 'd')) G.aimAngle = Math.min(0.14, G.aimAngle + 0.004);
    if (G.phase === 'aim' && k === 'arrowup') G.aimAngle -= 0.004;
    if (G.phase === 'aim' && k === 'arrowdown') G.aimAngle += 0.004;
    if (G.phase === 'spin' && (k === 'a' || k === 'arrowleft')) G.spinChoice = -1;
    if (G.phase === 'spin' && (k === 'd' || k === 'arrowright')) G.spinChoice = 1;
    if (G.phase === 'spin' && (k === 's' || k === 'arrowdown')) G.spinChoice = 0;
    if (k === ' ' || k === 'enter') { e.preventDefault(); advanceShot(); }
  } else if (k === ' ' || k === 'enter') {
    if (G.screen === 'endScore') (G.mode === 'training' ? nextAfterChallenge : nextAfterEnd)();
    else if (G.screen === 'champion') G.screen = 'menu';
  }
});

// ---- update ----
let lastT = performance.now();
function update(now) {
  const dt = Math.min(0.05, (now - lastT) / 1000); lastT = now;
  G.time += dt;
  if (G.messageT > 0) G.messageT -= dt;
  G.mouse.speed *= Math.pow(0.02, dt);          // decay mouse-sweep energy
  if (!G.paused && !G.frozen && G.screen === 'play') {
    if (G.phase === 'power') {
      G.power += G.powerDir * dt * 0.85;
      if (G.power > 1) { G.power = 1; G.powerDir = -1; }
      if (G.power < 0) { G.power = 0; G.powerDir = 1; }
    }
    if (G.phase === 'aiWait') {
      G.aiTimer -= dt;
      if (G.aiTimer <= 0) aiThrow();
    }
    if (G.phase === 'sliding') {
      // sweeping: hold Space / hold mouse + wiggle, or just wiggle fast
      const want = (keysDown.has(' ') || G.mouse.down) ? Math.max(0.55, G.mouse.speed) : G.mouse.speed;
      G.sweep += ((isHumanTurn() || G.mode === 'versus' ? want : 0.35) - G.sweep) * Math.min(1, dt * 9);
      const lead = fastestOf(G.turn);
      if (lead && G.sweep > 0.3) {
        const sp = Math.hypot(lead.vx, lead.vy) || 1;
        G.sweepTrail.push({ x: lead.x + lead.vx / sp * 30, y: lead.y + lead.vy / sp * 30, a: 0.85, r: 15 + G.sweep * 13 });
        if (G.sweepTrail.length > 260) G.sweepTrail.shift();
      }
      // sub-step physics for stable collisions at takeout weight
      const steps = 4;
      for (let i = 0; i < steps; i++) stepPhysics(dt / steps);
      if (!anyMoving()) { G.sweep = 0; settleDelivery(); }
    }
  }
  for (const t of G.sweepTrail) t.a -= dt * 0.16;
  G.sweepTrail = G.sweepTrail.filter(t => t.a > 0);
  if (slideGain) {
    const lead = G.phase === 'sliding' ? fastestOf(G.turn) : null;
    const target = muted || !lead ? 0 : Math.min(0.11, Math.hypot(lead.vx, lead.vy) / 4200) * (1 + G.sweep * 0.7);
    slideGain.gain.value += (target - slideGain.gain.value) * 0.12;
  }
  draw();
  requestAnimationFrame(update);
}
const keysDown = new Set();
window.addEventListener('keydown', e => keysDown.add(e.key.toLowerCase()));
window.addEventListener('keyup', e => keysDown.delete(e.key.toLowerCase()));

// ---- drawing helpers ----
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function text(str, x, y, size, color = '#fff', align = 'left', weight = 800) {
  ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillStyle = color; ctx.fillText(str, x, y);
}
function drawStone(s, ghost = false) {
  const t = TEAMS[s.team];
  ctx.save();
  ctx.globalAlpha = ghost ? 0.55 : 1;
  ctx.beginPath(); ctx.ellipse(s.x + 3, s.y + 5, STONE_R, STONE_R * 0.92, 0, 0, 6.29);
  ctx.fillStyle = 'rgba(20,50,80,0.28)'; ctx.fill();
  const g = ctx.createRadialGradient(s.x - 6, s.y - 7, 3, s.x, s.y, STONE_R + 2);
  g.addColorStop(0, '#f4f7fa'); g.addColorStop(0.55, '#c3ccd4'); g.addColorStop(1, '#7e8a96');
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R, 0, 6.29); ctx.fillStyle = g; ctx.fill();
  ctx.lineWidth = 1.6; ctx.strokeStyle = 'rgba(40,60,80,0.55)'; ctx.stroke();
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R * 0.72, 0, 6.29);
  ctx.fillStyle = t.color; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = t.dark; ctx.stroke();
  // handle, rotated by spin
  ctx.translate(s.x, s.y); ctx.rotate(s.rot);
  ctx.fillStyle = t.dark; rr(-11, -3.4, 22, 6.8, 3.4); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.75)'; rr(-11, -3.4, 22, 2.2, 1.1); ctx.fill();
  ctx.restore();
}
function drawSheet() {
  // arena backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0a1a30'); bg.addColorStop(0.5, '#10263f'); bg.addColorStop(1, '#081426');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  // aurora ribbons over the arena
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    for (let x = 0; x <= W; x += 32) {
      const y = 26 + i * 22 + Math.sin(x / 190 + G.time * 0.35 + i * 1.7) * 13;
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = ['rgba(64,255,190,0.20)', 'rgba(96,200,255,0.16)', 'rgba(190,120,255,0.13)'][i];
    ctx.lineWidth = 15 - i * 3; ctx.stroke();
  }
  // boards
  ctx.fillStyle = '#173a5e'; rr(SHEET.x - 14, SHEET.y - 14, SHEET.w + 28, SHEET.h + 28, 16); ctx.fill();
  ctx.fillStyle = '#1e4a78'; rr(SHEET.x - 14, SHEET.y - 14, SHEET.w + 28, 12, 6); ctx.fill();
  // ice
  const ice = ctx.createLinearGradient(SHEET.x, SHEET.y, SHEET.x + SHEET.w, SHEET.y + SHEET.h);
  ice.addColorStop(0, '#dceefb'); ice.addColorStop(0.5, '#eef7ff'); ice.addColorStop(1, '#d3e7f8');
  ctx.fillStyle = ice; rr(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 8); ctx.fill();
  ctx.save(); rr(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 8); ctx.clip();
  for (const p of pebbles) {
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.29);
    ctx.fillStyle = `rgba(120,170,215,${p.a})`; ctx.fill();
  }
  // free guard zone tint
  ctx.fillStyle = 'rgba(255,190,60,0.10)';
  ctx.fillRect(HOG_X, CY - HOUSE_R[0], (TEE.x - HOUSE_R[0]) - HOG_X, HOUSE_R[0] * 2);
  // house rings
  const ringCols = ['#2f7fd0', '#ffffff', '#e5322d', '#ffffff'];
  HOUSE_R.forEach((r, i) => {
    ctx.beginPath(); ctx.arc(TEE.x, TEE.y, r, 0, 6.29);
    ctx.fillStyle = ringCols[i]; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(30,70,110,0.35)'; ctx.stroke();
  });
  ctx.beginPath(); ctx.arc(TEE.x, TEE.y, BUTTON_R, 0, 6.29);
  ctx.fillStyle = '#f7b500'; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(120,80,0,0.5)'; ctx.stroke();
  // lines
  ctx.strokeStyle = 'rgba(47,127,208,0.75)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(SHEET.x, CY); ctx.lineTo(SHEET.x + SHEET.w, CY); ctx.stroke();
  ctx.strokeStyle = 'rgba(229,50,45,0.8)'; ctx.lineWidth = 5;
  ctx.beginPath(); ctx.moveTo(HOG_X, SHEET.y); ctx.lineTo(HOG_X, SHEET.y + SHEET.h); ctx.stroke();
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(BACK_X, SHEET.y); ctx.lineTo(BACK_X, SHEET.y + SHEET.h); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(TEE.x, SHEET.y); ctx.lineTo(TEE.x, SHEET.y + SHEET.h); ctx.stroke();
  ctx.strokeStyle = 'rgba(47,127,208,0.5)';
  ctx.beginPath(); ctx.moveTo(HACK.x, SHEET.y); ctx.lineTo(HACK.x, SHEET.y + SHEET.h); ctx.stroke();
  // hack
  ctx.fillStyle = '#33506e'; rr(HACK.x - 26, CY - 16, 16, 32, 4); ctx.fill();
  // labels
  text('HOG LINE', HOG_X, SHEET.y + 20, 15, 'rgba(160,30,25,0.85)', 'center');
  text('FREE GUARD ZONE', (HOG_X + TEE.x - HOUSE_R[0]) / 2, CY - HOUSE_R[0] + 18, 15, 'rgba(150,100,10,0.8)', 'center');
  text('HOUSE', TEE.x, TEE.y - HOUSE_R[0] - 22, 17, 'rgba(25,80,140,0.9)', 'center');
  text('BACK LINE', BACK_X, SHEET.y + SHEET.h - 18, 13, 'rgba(160,30,25,0.75)', 'center');
  ctx.restore();
}
function drawSweepTrail() {
  for (const t of G.sweepTrail) {
    ctx.beginPath(); ctx.ellipse(t.x, t.y, t.r * 1.5, t.r * 0.72, 0, 0, 6.29);
    ctx.fillStyle = `rgba(255,255,255,${Math.max(0, t.a) * 0.5})`; ctx.fill();
    ctx.strokeStyle = `rgba(140,200,245,${Math.max(0, t.a) * 0.55})`; ctx.lineWidth = 2; ctx.stroke();
  }
}
function drawBroom() {
  if (G.phase !== 'sliding' || G.sweep < 0.18) return;
  const lead = fastestOf(G.turn);
  if (!lead) return;
  const sp = Math.hypot(lead.vx, lead.vy) || 1;
  const ux = lead.vx / sp, uy = lead.vy / sp;
  const bx = lead.x + ux * 44, by = lead.y + uy * 44;
  const wig = Math.sin(G.time * 34) * 13 * G.sweep;
  ctx.save(); ctx.translate(bx - uy * wig, by + ux * wig); ctx.rotate(Math.atan2(uy, ux));
  ctx.strokeStyle = '#8a5a2b'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(6, 0); ctx.lineTo(74, -34); ctx.stroke();
  ctx.fillStyle = TEAMS[G.turn].color; rr(-7, -24, 15, 48, 5); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  for (let i = -20; i <= 20; i += 6) ctx.fillRect(-7, i, 15, 2.4);
  ctx.restore();
  text('SWEEP!', bx, by - 46, 24, '#0d5aa6', 'center');
}
// ---- live shot-rock tracker (shown while a delivery is sliding) ----
function trackedStone() {
  const delivered = G.stones.find(s => s.id === G.deliveredId);
  if (delivered && !delivered.dead && (delivered.vx !== 0 || delivered.vy !== 0)) return delivered;
  // shooter stopped/dead but struck stones still moving: follow the fastest one
  let best = null, bs = 0;
  for (const s of G.stones) {
    if (s.dead) continue;
    const sp = Math.hypot(s.vx, s.vy);
    if (sp > bs) { bs = sp; best = s; }
  }
  return best || delivered || null;
}
function predictStop(s) {
  // Roll the tracked stone forward with the same curl + friction the physics
  // uses (sweep-adjusted), stopping at first contact or out of play.
  let { x, y, vx, vy } = s;
  const dec = (G.sweep > 0.25 && s.team === G.turn) ? SWEEP_FRICTION : FRICTION;
  const points = [];
  const dt = 1 / 30;
  for (let i = 0; i < 900; i++) {
    const sp = Math.hypot(vx, vy);
    if (sp < 2) break;
    if (s.spin !== 0) {
      const curlA = s.spin * 9.5 * Math.min(1, 130 / Math.max(sp, 40));
      vx += (-vy / sp) * curlA * dt; vy += (vx / sp) * curlA * dt;
    }
    const nsp = Math.max(0, sp - dec * dt), k = sp ? nsp / sp : 0;
    vx *= k; vy *= k; x += vx * dt; y += vy * dt;
    if (i % 4 === 0) points.push({ x, y });
    if (y < SHEET.y + 4 || y > SHEET.y + SHEET.h - 4 || x > BACK_X + STONE_R) return { points, x, y, out: true, contact: false };
    const hit = G.stones.some(o => o !== s && !o.dead && Math.hypot(o.x - x, o.y - y) < STONE_R * 2);
    if (hit) return { points, x, y, out: false, contact: true };
  }
  return { points, x, y, out: false, contact: false };
}
function shotStatus(s, pred) {
  if (s.dead) return 'OUT OF PLAY';
  const inH = G.stones.filter(inHouse).sort((a, b) => distToTee(a) - distToTee(b));
  if (inH.length && inH[0] === s) return '★ SHOT ROCK — CLOSEST!';
  const predDist = Math.hypot(pred.x - TEE.x, pred.y - TEE.y);
  const bestOther = inH.filter(o => o !== s).reduce((m, o) => Math.min(m, distToTee(o)), Infinity);
  if (pred.contact) return 'PROJECTED CONTACT';
  if (pred.out) return 'PROJECTED: THROUGH HOUSE';
  if (predDist <= HOUSE_R[0] && predDist < bestOther) return '★ PROJECTED SHOT ROCK';
  if (predDist <= HOUSE_R[0]) return 'PROJECTED: IN THE HOUSE';
  if (pred.x < HOG_X) return 'PROJECTED: SHORT — HOG RISK';
  if (pred.x < TEE.x - HOUSE_R[0]) return 'PROJECTED: GUARD';
  if (Math.hypot(s.vx, s.vy) > 300) return 'TAKEOUT WEIGHT';
  return 'DRAWING TO THE HOUSE';
}
function drawTracker() {
  if (G.screen !== 'play' || G.phase !== 'sliding') return;
  const s = trackedStone();
  if (!s) return;
  const pred = predictStop(s);
  const team = TEAMS[s.team];
  // projected trajectory + predicted stop marker on the ice
  ctx.save();
  for (const p of pred.points) {
    ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, 6.29);
    ctx.fillStyle = team.color; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.stroke();
  }
  if (!pred.out) {
    const pulse = 24 + Math.sin(G.time * 6) * 3;
    ctx.beginPath(); ctx.arc(pred.x, pred.y, pulse, 0, 6.29);
    ctx.setLineDash([8, 6]); ctx.lineWidth = 4; ctx.strokeStyle = team.color; ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = '#0d3a5f'; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pred.x - 9, pred.y); ctx.lineTo(pred.x + 9, pred.y);
    ctx.moveTo(pred.x, pred.y - 9); ctx.lineTo(pred.x, pred.y + 9);
    ctx.stroke();
    const label = pred.contact ? 'CONTACT POINT' : 'PREDICTED STOP';
    ctx.font = '800 16px "Segoe UI", system-ui, sans-serif';
    const lw = ctx.measureText(label).width + 24;
    const lx = Math.max(SHEET.x + 6, Math.min(pred.x - lw / 2, SHEET.x + SHEET.w - lw - 6));
    const ly = pred.y - pulse - 34 < SHEET.y + 8 ? pred.y + pulse + 12 : pred.y - pulse - 34;
    ctx.fillStyle = 'rgba(6,26,48,0.92)'; rr(lx, ly, lw, 28, 14); ctx.fill();
    text(label, lx + lw / 2, ly + 15, 16, '#ffd54f', 'center');
  }
  ctx.restore();
  // big-readout panel, top-left of the sheet (clear of the house)
  const x = 64, y = 222, w = 460, h = 176;
  ctx.fillStyle = 'rgba(5,18,34,0.94)'; rr(x, y, w, h, 18); ctx.fill();
  ctx.strokeStyle = team.color; ctx.lineWidth = 4; rr(x, y, w, h, 18); ctx.stroke();
  const blink = Math.sin(G.time * 7) > -0.2;
  ctx.beginPath(); ctx.arc(x + 30, y + 32, 9, 0, 6.29);
  ctx.fillStyle = blink ? '#ff3b30' : 'rgba(255,59,48,0.3)'; ctx.fill();
  text('LIVE SHOT TRACKER', x + 50, y + 33, 30, '#fff');
  ctx.fillStyle = team.color; rr(x + w - 104, y + 14, 86, 36, 10); ctx.fill();
  text(team.name, x + w - 61, y + 33, 21, '#fff', 'center');
  const speed = Math.hypot(s.vx, s.vy) / PX_PER_M;
  const toButton = distToTee(s) / PX_PER_M;
  text('SPEED', x + 28, y + 76, 18, '#9fdcff', 'left', 700);
  text('TO BUTTON', x + 258, y + 76, 18, '#9fdcff', 'left', 700);
  text(`${speed.toFixed(1)} m/s`, x + 26, y + 112, 52, '#fff');
  text(`${toButton.toFixed(1)} m`, x + 256, y + 112, 52, '#ffd54f');
  ctx.strokeStyle = 'rgba(140,200,245,0.35)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(x + 238, y + 62); ctx.lineTo(x + 238, y + 128); ctx.stroke();
  ctx.fillStyle = team.color; rr(x + 18, y + 136, w - 36, 32, 16); ctx.fill();
  const status = shotStatus(s, pred);
  ctx.font = '800 23px "Segoe UI", system-ui, sans-serif';
  const fit = Math.min(23, Math.floor(23 * (w - 64) / Math.max(1, ctx.measureText(status).width)));
  text(status, x + w / 2, y + 153, fit, '#fff', 'center');
}
function drawAimGuide() {
  if (G.screen !== 'play' || !isHumanTurn()) return;
  if (G.phase !== 'aim' && G.phase !== 'power' && G.phase !== 'spin') return;
  const spin = G.phase === 'spin' ? G.spinChoice : G.spinChoice;
  const speed = G.phase === 'aim' ? 320 : 185 + (G.phase === 'power' ? G.power : G.power) * 300;
  // simulate the delivery for the dotted preview
  let x = HACK.x, y = HACK.y, vx = Math.cos(G.aimAngle) * speed, vy = Math.sin(G.aimAngle) * speed;
  ctx.save();
  for (let i = 0; i < 240; i++) {
    const sp = Math.hypot(vx, vy); if (sp < 4) break;
    if (spin !== 0) {
      const curlA = spin * 9.5 * Math.min(1, 130 / Math.max(sp, 40));
      vx += (-vy / sp) * curlA * 0.045; vy += (vx / sp) * curlA * 0.045;
    }
    const nsp = Math.max(0, sp - FRICTION * 0.045), k = sp ? nsp / sp : 0;
    vx *= k; vy *= k; x += vx * 0.045; y += vy * 0.045;
    if (i % 3 === 0) {
      ctx.beginPath(); ctx.arc(x, y, 4.2, 0, 6.29);
      ctx.fillStyle = `rgba(13,90,166,${0.75 - i / 340})`; ctx.fill();
    }
    if (x > BACK_X + 30 || y < SHEET.y || y > SHEET.y + SHEET.h) break;
  }
  ctx.restore();
  drawStone({ team: G.turn, x: HACK.x, y: HACK.y, rot: G.time * 0.6 }, true);
}
function drawHUD() {
  // top bar
  ctx.fillStyle = 'rgba(6,20,38,0.88)'; rr(40, 14, W - 80, 118, 16); ctx.fill();
  ctx.strokeStyle = 'rgba(110,190,255,0.35)'; ctx.lineWidth = 2; rr(40, 14, W - 80, 118, 16); ctx.stroke();
  if (G.mode === 'training') {
    text(`TRAINING ${G.challenge + 1}/6`, 66, 46, 30, '#9fdcff');
    text(CHALLENGES[G.challenge].name.toUpperCase(), 66, 88, 34, '#fff');
    text(`SCORE ${G.challengeScore}`, W - 66, 62, 40, '#ffd54f', 'right');
    text('2 throws each', W - 66, 102, 19, '#bcd9f5', 'right', 600);
  } else {
    const rivalLabel = G.mode === 'tournament' ? `${RIVALS[G.rival].stage} · vs ${RIVALS[G.rival].name}` : 'LOCAL 2P · SAME KEYBOARD';
    text(rivalLabel.toUpperCase(), 66, 40, 19, '#9fdcff', 'left', 700);
    text(`END ${Math.min(G.end, ENDS)}${G.end > ENDS ? ' (EXTRA)' : ' / ' + ENDS}`, 66, 88, 42, '#fff');
    // score big in the middle
    text(`${G.score[0]}`, 520, 66, 62, TEAMS[0].light, 'center');
    text('—', 640, 66, 44, '#7fa8c9', 'center');
    text(`${G.score[1]}`, 760, 66, 62, TEAMS[1].light, 'center');
    text(teamName(0), 520, 112, 16, '#cfe6fa', 'center', 700);
    text(teamName(1), 760, 112, 16, '#cfe6fa', 'center', 700);
    text(`🔨 HAMMER: ${TEAMS[G.hammer].name}`, W - 66, 48, 26, '#ffd54f', 'right');
    text('last stone of the end', W - 66, 82, 17, '#bcd9f5', 'right', 600);
  }
  // stones remaining pips
  if (G.mode !== 'training') {
    for (let t = 0; t < 2; t++) {
      const y = 716 + t * 40;
      text(TEAMS[t].name, 66, y, 19, TEAMS[t].light, 'left');
      for (let i = 0; i < STONES_PER_END; i++) {
        const x = 196 + i * 40;
        ctx.beginPath(); ctx.arc(x, y, 14, 0, 6.29);
        if (i < STONES_PER_END - G.thrown[t]) { ctx.fillStyle = TEAMS[t].color; ctx.fill(); ctx.strokeStyle = TEAMS[t].dark; }
        else { ctx.fillStyle = 'rgba(255,255,255,0.08)'; ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,0.25)'; }
        ctx.lineWidth = 2; ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, 6, 0, 6.29);
        ctx.fillStyle = i < STONES_PER_END - G.thrown[t] ? 'rgba(255,255,255,0.85)' : 'rgba(255,255,255,0.15)'; ctx.fill();
      }
      if (G.turn === t && G.screen === 'play') text('◀ THROWING', 196 + STONES_PER_END * 40 + 8, y, 19, '#fff');
    }
  }
  // message banner
  if (G.messageT > 0 && G.message && G.screen === 'play') {
    ctx.font = '800 25px "Segoe UI", system-ui, sans-serif';
    const w = Math.min(W - 120, ctx.measureText(G.message).width + 56);
    ctx.fillStyle = 'rgba(6,26,48,0.9)'; rr((W - w) / 2, SHEET.y + 8, w, 46, 23); ctx.fill();
    ctx.strokeStyle = 'rgba(255,213,79,0.6)'; ctx.lineWidth = 2; rr((W - w) / 2, SHEET.y + 8, w, 46, 23); ctx.stroke();
    text(G.message, W / 2, SHEET.y + 32, 25, '#fff', 'center');
  }
  if (G.paused) {
    ctx.fillStyle = 'rgba(4,14,28,0.72)'; ctx.fillRect(0, 0, W, H);
    text('PAUSED', W / 2, H / 2 - 20, 64, '#fff', 'center');
    text('P to resume · Esc for menu', W / 2, H / 2 + 36, 24, '#bcd9f5', 'center', 600);
  }
}
function drawShotPanel() {
  if (G.screen !== 'play') return;
  const x = 66, y = 716, w = 620, h = 68;
  if (G.mode !== 'training' && G.phase !== 'sliding') { /* panel sits under pips area only in training */ }
  const human = isHumanTurn();
  let title = '', hint = '';
  if (G.phase === 'aim') { title = human ? '① AIM — move mouse / ←→' : `${teamName(G.turn)} is reading the ice…`; hint = human ? 'Click or Space to lock the line' : ''; }
  if (G.phase === 'power') { title = '② POWER — click to lock the weight'; hint = 'Draw ≈ middle · Takeout ≈ top'; }
  if (G.phase === 'spin') { title = '③ CURL — A ↺ up · S straight · D ↻ down'; hint = 'Click / Space to deliver!'; }
  if (G.phase === 'sliding') { title = G.sweep > 0.3 ? '🧹 SWEEPING — friction cut!' : 'Stone away!'; hint = 'Hold Space / wiggle mouse to sweep & carry it further'; }
  if (G.phase === 'aiWait') { title = `${teamName(G.turn)} to throw…`; hint = 'Watch the line they choose'; }
  ctx.fillStyle = 'rgba(6,20,38,0.9)';
  const px = G.mode === 'training' ? x : 66, py = G.mode === 'training' ? y : 716;
  // In match modes the pips occupy the bottom-left; put the panel bottom-right instead.
  const bx = G.mode === 'training' ? px : 700, bw = G.mode === 'training' ? w : 514;
  rr(bx, py - 6, bw, h + 12, 14); ctx.fill();
  ctx.strokeStyle = TEAMS[G.turn].color; ctx.lineWidth = 3; rr(bx, py - 6, bw, h + 12, 14); ctx.stroke();
  text(title, bx + 20, py + 16, 23, '#fff');
  if (hint) text(hint, bx + 20, py + 46, 18, '#bcd9f5', 'left', 600);
  // power bar (always visible during power/spin, big)
  if (G.phase === 'power' || G.phase === 'spin') {
    const bx2 = 330, by2 = 258, bw2 = 620, bh2 = 40;
    ctx.fillStyle = 'rgba(6,20,38,0.92)'; rr(bx2 - 16, by2 - 44, bw2 + 32, bh2 + 66, 14); ctx.fill();
    text(G.phase === 'power' ? 'POWER — CLICK TO LOCK' : 'WEIGHT LOCKED', W / 2, by2 - 20, 24, '#ffd54f', 'center');
    const grad = ctx.createLinearGradient(bx2, 0, bx2 + bw2, 0);
    grad.addColorStop(0, '#39d353'); grad.addColorStop(0.55, '#ffd54f'); grad.addColorStop(1, '#e5322d');
    ctx.fillStyle = 'rgba(255,255,255,0.14)'; rr(bx2, by2, bw2, bh2, 10); ctx.fill();
    ctx.fillStyle = grad; rr(bx2, by2, Math.max(14, bw2 * G.power), bh2, 10); ctx.fill();
    // draw-weight marker
    const drawP = (Math.sqrt(2 * FRICTION * (TEE.x - HACK.x)) - 185) / 300;
    ctx.fillStyle = '#fff'; ctx.fillRect(bx2 + bw2 * drawP - 2, by2 - 6, 4, bh2 + 12);
    text('DRAW', bx2 + bw2 * drawP, by2 + bh2 + 16, 15, '#fff', 'center', 700);
    text('GUARD', bx2 + bw2 * 0.18, by2 + bh2 + 16, 15, '#bcd9f5', 'center', 700);
    text('TAKEOUT', bx2 + bw2 * 0.92, by2 + bh2 + 16, 15, '#ffb3ae', 'center', 700);
  }
  if (G.phase === 'spin') {
    const labels = [['↺ CURL UP (A)', -1], ['STRAIGHT (S)', 0], ['↻ CURL DOWN (D)', 1]];
    labels.forEach(([label, v], i) => {
      const bx3 = 400 + i * 190, by3 = 356;
      const sel = G.spinChoice === v;
      ctx.fillStyle = sel ? TEAMS[G.turn].color : 'rgba(6,20,38,0.9)';
      rr(bx3, by3, 176, 52, 12); ctx.fill();
      ctx.strokeStyle = sel ? '#fff' : 'rgba(140,200,245,0.5)'; ctx.lineWidth = sel ? 3 : 2;
      rr(bx3, by3, 176, 52, 12); ctx.stroke();
      text(label, bx3 + 88, by3 + 27, 19, '#fff', 'center');
      addButton(bx3, by3, 176, 52, label, () => { G.spinChoice = v; });
    });
  }
  if (G.phase === 'sliding') {
    // sweep meter
    const bx4 = 880, by4 = 618;
    ctx.fillStyle = 'rgba(6,20,38,0.9)'; rr(bx4, by4 - 36, 300, 84, 12); ctx.fill();
    text('SWEEP POWER', bx4 + 150, by4 - 14, 18, '#9fdcff', 'center', 700);
    ctx.fillStyle = 'rgba(255,255,255,0.14)'; rr(bx4 + 16, by4 + 4, 268, 24, 8); ctx.fill();
    ctx.fillStyle = G.sweep > 0.3 ? '#39d353' : '#5b7d99';
    rr(bx4 + 16, by4 + 4, Math.max(8, 268 * G.sweep), 24, 8); ctx.fill();
  }
}
function drawMenu() {
  drawSheet();
  // demo stones in the house so the cover shows the game
  const demo = [
    { team: 0, x: TEE.x - 26, y: CY - 18, rot: 0.6 }, { team: 1, x: TEE.x + 34, y: CY + 26, rot: 2.1 },
    { team: 0, x: TEE.x + 8, y: CY + 66, rot: 1.2 }, { team: 1, x: TEE.x - 88, y: CY - 52, rot: 4.0 },
    { team: 0, x: 790, y: CY - 6, rot: 0.2 }, { team: 1, x: 700, y: CY + 44, rot: 3.3 },
  ];
  // sweep trail arc toward the house
  for (let i = 0; i < 26; i++) {
    const t = i / 26, x = 620 + t * 330, y = CY + 60 - t * 66 + Math.sin(t * 3) * 8;
    ctx.beginPath(); ctx.ellipse(x, y, 22, 10, -0.18, 0, 6.29);
    ctx.fillStyle = `rgba(255,255,255,${0.10 + t * 0.30})`; ctx.fill();
  }
  demo.forEach(s => drawStone(s));
  // left panel
  ctx.fillStyle = 'rgba(5,18,34,0.93)'; rr(44, 40, 600, 720, 22); ctx.fill();
  ctx.strokeStyle = 'rgba(110,190,255,0.45)'; ctx.lineWidth = 2; rr(44, 40, 600, 720, 22); ctx.stroke();
  text('🥌 AURORA', 80, 102, 66, '#fff');
  text('CURLING CLUB', 80, 164, 66, '#7fd4ff');
  text('8 ENDS · 3 AI RIVALS · 16 STONES AN END', 80, 212, 23, '#ffd54f');
  text('Aim, set the weight, pick your curl — then sweep', 80, 248, 20, '#cfe6fa', 'left', 600);
  text('it home. Live shot-rock tracker on every delivery.', 80, 276, 20, '#cfe6fa', 'left', 600);
  // ladder
  RIVALS.forEach((r, i) => {
    const y = 306 + i * 62;
    ctx.fillStyle = 'rgba(255,255,255,0.06)'; rr(80, y, 528, 52, 12); ctx.fill();
    ctx.beginPath(); ctx.arc(112, y + 26, 16, 0, 6.29); ctx.fillStyle = r.color; ctx.fill();
    text(r.stage, 144, y + 17, 16, '#9fdcff', 'left', 700);
    text(`${r.name} — ${r.title}`, 144, y + 38, 21, '#fff');
    text('★'.repeat(i + 1), 588, y + 26, 20, '#ffd54f', 'right');
  });
  const btns = [
    ['▶  TOURNAMENT — beat all 3 rivals', () => startMatch('tournament', 0), true],
    ['👥  LOCAL 2P — red vs yellow', () => startMatch('versus'), false],
    ['🎯  TRAINING — 6 shot challenges', () => startMatch('training'), false],
  ];
  btns.forEach(([label, action, primary], i) => {
    const y = 506 + i * 66;
    ctx.fillStyle = primary ? '#e5322d' : 'rgba(255,255,255,0.10)';
    rr(80, y, 528, 54, 14); ctx.fill();
    if (!primary) { ctx.strokeStyle = 'rgba(140,200,245,0.55)'; ctx.lineWidth = 2; rr(80, y, 528, 54, 14); ctx.stroke(); }
    text(label, 344, y + 28, 24, '#fff', 'center');
    addButton(80, y, 528, 54, label, action, primary);
  });
  text('Mouse aim · Click ×3: line → power → curl', 344, 716, 17, '#8fb8d8', 'center', 600);
  text('Hold Space / wiggle mouse to sweep · M mute · P pause', 344, 742, 17, '#8fb8d8', 'center', 600);
}
function drawEndScore() {
  drawSheet(); drawSweepTrail();
  G.stones.filter(s => !s.dead).forEach(s => drawStone(s));
  drawHUD();
  ctx.fillStyle = 'rgba(4,14,28,0.55)'; ctx.fillRect(0, 0, W, H);
  const x = 300, y = 150, w = 680, h = 500;
  ctx.fillStyle = 'rgba(6,22,40,0.97)'; rr(x, y, w, h, 22); ctx.fill();
  ctx.strokeStyle = 'rgba(255,213,79,0.65)'; ctx.lineWidth = 3; rr(x, y, w, h, 22); ctx.stroke();
  if (G.mode === 'training') {
    const c = CHALLENGES[G.challenge];
    text(`CHALLENGE ${G.challenge + 1}/6 COMPLETE`, W / 2, y + 56, 26, '#9fdcff', 'center', 700);
    text(c.name.toUpperCase(), W / 2, y + 104, 46, '#fff', 'center');
    text(`${G.lastEnd.points} PTS`, W / 2, y + 176, 72, '#ffd54f', 'center');
    text(G.lastEnd.note || '', W / 2, y + 232, 24, '#cfe6fa', 'center', 600);
    text(`Running total: ${G.challengeScore} / ${(G.challenge + 1) * 100}`, W / 2, y + 292, 28, '#fff', 'center');
    const label = G.challenge >= CHALLENGES.length - 1 ? 'SEE FINAL GRADE ▶' : 'NEXT CHALLENGE ▶';
    ctx.fillStyle = '#e5322d'; rr(W / 2 - 190, y + 360, 380, 62, 15); ctx.fill();
    text(label, W / 2, y + 392, 26, '#fff', 'center');
    addButton(W / 2 - 190, y + 360, 380, 62, label, nextAfterChallenge, true);
    return;
  }
  const le = G.lastEnd;
  text(`END ${G.end} COMPLETE`, W / 2, y + 52, 26, '#9fdcff', 'center', 700);
  if (le.points === 0) text('BLANK END — NO SCORE', W / 2, y + 104, 42, '#fff', 'center');
  else text(`${teamName(le.scorer)} +${le.points}`, W / 2, y + 104, 48, TEAMS[le.scorer].light, 'center');
  text(`MATCH  ${G.score[0]} — ${G.score[1]}`, W / 2, y + 158, 36, '#ffd54f', 'center');
  // scoreboard table
  const tx = x + 60, tw = w - 120, colW = tw / (ENDS + 2);
  text('END', tx + colW / 2, y + 216, 17, '#9fdcff', 'center', 700);
  for (let e = 0; e < ENDS; e++) text(String(e + 1), tx + colW * (e + 1.5), y + 216, 18, '#9fdcff', 'center', 700);
  text('TOT', tx + colW * (ENDS + 1.5), y + 216, 17, '#ffd54f', 'center', 700);
  for (let t = 0; t < 2; t++) {
    const ry = y + 262 + t * 56;
    ctx.fillStyle = t === 0 ? 'rgba(229,50,45,0.16)' : 'rgba(247,181,0,0.16)';
    rr(tx, ry - 24, tw, 48, 9); ctx.fill();
    text(TEAMS[t].name, tx + 10, ry, 16, TEAMS[t].light, 'left');
    for (let e = 0; e < ENDS; e++) {
      const s = G.endScores[e];
      text(s ? String(s[t]) : '·', tx + colW * (e + 1.5), ry, 24, '#fff', 'center');
    }
    text(String(G.score[t]), tx + colW * (ENDS + 1.5), ry, 28, '#ffd54f', 'center');
  }
  const tied = G.score[0] === G.score[1];
  const done = G.end >= ENDS && !tied;
  text(done ? 'Match decided!' : `🔨 Hammer next end: ${TEAMS[G.hammer].name}`, W / 2, y + 396, 24, '#cfe6fa', 'center', 700);
  const label = done ? 'FINAL RESULT ▶' : (G.end >= ENDS ? 'EXTRA END ▶' : `START END ${G.end + 1} ▶`);
  ctx.fillStyle = '#e5322d'; rr(W / 2 - 190, y + 420, 380, 58, 15); ctx.fill();
  text(label, W / 2, y + 450, 26, '#fff', 'center');
  addButton(W / 2 - 190, y + 420, 380, 58, label, nextAfterEnd, true);
}
function drawChampion() {
  drawSheet();
  const demo = [
    { team: 0, x: TEE.x - 20, y: CY - 14, rot: 0.6 }, { team: 1, x: TEE.x + 40, y: CY + 30, rot: 2.1 },
    { team: 0, x: TEE.x + 4, y: CY + 70, rot: 1.2 }, { team: 1, x: 790, y: CY - 8, rot: 0.2 },
  ];
  demo.forEach(s => drawStone(s));
  // confetti
  for (let i = 0; i < 90; i++) {
    const px = (i * 149) % W, py = ((i * 97 + G.time * 60) % (H + 40)) - 20;
    ctx.save(); ctx.translate(px, py); ctx.rotate(i + G.time * 2);
    ctx.fillStyle = ['#e5322d', '#f7b500', '#39d353', '#4fc3f7', '#ba68c8'][i % 5];
    ctx.fillRect(-5, -3, 10, 6); ctx.restore();
  }
  ctx.fillStyle = 'rgba(5,18,34,0.94)'; rr(240, 120, 800, 560, 24); ctx.fill();
  ctx.strokeStyle = '#ffd54f'; ctx.lineWidth = 3; rr(240, 120, 800, 560, 24); ctx.stroke();
  if (G.mode === 'training') {
    const grade = G.challengeScore >= 450 ? 'S — OLYMPIC SKIP' : G.challengeScore >= 350 ? 'A — CLUB CHAMPION' : G.challengeScore >= 240 ? 'B — STEADY HAND' : 'C — KEEP PRACTISING';
    text('🏆 TRAINING COMPLETE', W / 2, 220, 44, '#fff', 'center');
    text(`${G.challengeScore} / 600 PTS`, W / 2, 310, 76, '#ffd54f', 'center');
    text(grade, W / 2, 386, 34, '#7fd4ff', 'center');
  } else if (G.mode === 'tournament' && G.winner === 0 && G.rival < RIVALS.length - 1) {
    text('🎉 MATCH WON!', W / 2, 216, 52, '#fff', 'center');
    text(`You beat ${RIVALS[G.rival].name}  ${G.score[0]} — ${G.score[1]}`, W / 2, 288, 32, '#ffd54f', 'center');
    text(`Next: ${RIVALS[G.rival + 1].stage} vs ${RIVALS[G.rival + 1].name} — ${RIVALS[G.rival + 1].title}`, W / 2, 348, 25, '#cfe6fa', 'center', 600);
    ctx.fillStyle = '#e5322d'; rr(W / 2 - 220, 420, 440, 64, 15); ctx.fill();
    text(`▶  PLAY THE ${RIVALS[G.rival + 1].stage}`, W / 2, 453, 27, '#fff', 'center');
    addButton(W / 2 - 220, 420, 440, 64, 'next', () => startMatch('tournament', G.rival + 1), true);
  } else {
    const champ = G.mode === 'tournament' && G.winner === 0;
    text(champ ? '🏆 AURORA CHAMPION!' : '🏆 MATCH RESULT', W / 2, 216, 50, '#fff', 'center');
    text(`${teamName(G.winner)} WINS`, W / 2, 292, 40, TEAMS[G.winner].light, 'center');
    text(`Final score  ${G.score[0]} — ${G.score[1]}  over ${G.endScores.length} ends`, W / 2, 352, 28, '#ffd54f', 'center');
    if (G.mode === 'tournament' && G.winner !== 0) text(`${RIVALS[G.rival].name} takes it — run it back, skip.`, W / 2, 402, 23, '#cfe6fa', 'center', 600);
    if (champ) text('League → Semi-final → Final. The aurora cup is yours. 🌌', W / 2, 402, 23, '#cfe6fa', 'center', 600);
  }
  ctx.fillStyle = 'rgba(255,255,255,0.12)'; rr(W / 2 - 170, 540, 340, 58, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(140,200,245,0.6)'; ctx.lineWidth = 2; rr(W / 2 - 170, 540, 340, 58, 14); ctx.stroke();
  text('↩  BACK TO MENU', W / 2, 570, 25, '#fff', 'center');
  addButton(W / 2 - 170, 540, 340, 58, 'menu', () => { G.screen = 'menu'; });
}
function draw() {
  // fit canvas to window keeping 1280x800 logical space
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cw = canvas.clientWidth, ch = canvas.clientHeight;
  if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
    canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
  }
  const scale = Math.min(cw / W, ch / H) * dpr;
  ctx.setTransform(scale, 0, 0, scale, (canvas.width - W * scale) / 2, (canvas.height - H * scale) / 2);
  ctx.fillStyle = '#081426';
  ctx.fillRect(-(canvas.width / scale - W) / 2 - 4, -(canvas.height / scale - H) / 2 - 4, canvas.width / scale + 8, canvas.height / scale + 8);
  buttons.length = 0;
  if (G.screen === 'menu') { drawMenu(); return; }
  if (G.screen === 'endScore') { drawEndScore(); return; }
  if (G.screen === 'champion') { drawChampion(); return; }
  drawSheet();
  drawSweepTrail();
  drawAimGuide();
  G.stones.filter(s => !s.dead).forEach(s => drawStone(s));
  drawBroom();
  drawTracker();
  drawHUD();
  drawShotPanel();
}

// ---- staged scenes for screenshots (?shot=menu|aim|sweep|score) ----
function stageStones(list) { G.stones = list.map(([t, x, y, rot]) => { const s = newStone(t, x, y); s.rot = rot || 0; return s; }); }
function applyShot(name) {
  G.frozen = true;
  if (name === 'menu') { G.screen = 'menu'; return; }
  G.mode = 'tournament'; G.rival = 1; G.end = 5; G.hammer = 0;
  G.score = [4, 3]; G.endScores = [[2, 0], [0, 1], [1, 0], [1, 2]];
  G.screen = 'play';
  if (name === 'aim') {
    stageStones([
      [1, TEE.x - 14, CY - 20, 0.8], [0, TEE.x + 38, CY + 30, 2.2], [1, TEE.x - 70, CY + 58, 4.1],
      [0, 806, CY - 4, 0.3], [1, 726, CY + 52, 3.0], [0, TEE.x - 118, CY - 74, 1.5],
    ]);
    G.thrown = [3, 3]; G.turn = 0; G.phase = 'power'; G.power = 0.52; G.aimAngle = -0.018; G.spinChoice = 1;
    say('End 5 — your draw for shot rock. Lock the weight!', 99);
  } else if (name === 'sweep') {
    stageStones([
      [1, TEE.x - 16, CY - 64, 0.8], [0, TEE.x + 42, CY + 26, 2.2], [0, TEE.x - 62, CY + 64, 1.1],
      [1, TEE.x + 86, CY - 58, 4.4], [0, 800, CY + 6, 0.3], [1, 714, CY - 48, 3.0],
    ]);
    const lead = newStone(0, 860, CY - 28); lead.vx = 98; lead.vy = 2; lead.spin = 1; lead.rot = 1.4;
    G.stones.push(lead); G.deliveredId = lead.id;
    G.thrown = [5, 5]; G.turn = 0; G.phase = 'sliding'; G.sweep = 0.92;
    for (let i = 0; i < 46; i++) {
      const t = i / 46;
      G.sweepTrail.push({ x: 560 + t * 350, y: CY - 52 + t * 26 + Math.sin(t * 9) * 7, a: 0.25 + t * 0.6, r: 13 + t * 12 });
    }
    say('Sweep! Carry it past the guard onto the button!', 99);
  } else if (name === 'score') {
    stageStones([
      [0, TEE.x - 12, CY - 14, 0.6], [0, TEE.x + 34, CY + 30, 2.0], [1, TEE.x - 66, CY + 54, 4.0],
      [0, 806, CY - 4, 0.3], [1, TEE.x + 92, CY - 44, 1.7],
    ]);
    G.thrown = [8, 8]; G.turn = 0;
    G.end = 5; G.score = [6, 3];
    G.endScores = [[2, 0], [0, 1], [1, 0], [1, 2], [2, 0]];
    G.lastEnd = { scorer: 0, points: 2 };
    G.hammer = 1; G.screen = 'endScore';
    say('Red scores 2 in end 5', 99);
  }
}

// ---- headless QA: ?qa=1 simulates a full AI-vs-AI end synchronously ----
function runQA() {
  G.mode = 'tournament'; G.rival = 2; G.hammer = 1; G.score = [0, 0]; G.endScores = []; G.end = 1;
  startEnd();
  let guard = 0;
  while (G.screen === 'play' && guard++ < 40) {
    if (G.phase === 'aim' || G.phase === 'aiWait') { G.turn = G.turn; aiThrow(); }
    let steps = 0;
    while (anyMoving() && steps++ < 60 * 30) stepPhysics(1 / 60);
    if (G.phase === 'sliding') settleDelivery();
  }
  const ok = G.screen === 'endScore' && G.endScores.length === 1 && G.thrown[0] === 8 && G.thrown[1] === 8;
  statusEl.textContent = `QA_${ok ? 'OK' : 'FAIL'} endScore=${JSON.stringify(G.endScores)} thrown=${G.thrown} stones=${G.stones.filter(s => !s.dead).length}`;
  document.title = statusEl.textContent;
}

const params = new URLSearchParams(location.search);
if (params.has('shot')) applyShot(params.get('shot'));
if (params.has('qa')) runQA();
window.__curling = { G, startMatch, deliver, stepPhysics, scoreEnd, predictStop, shotStatus, CHALLENGES, RIVALS };
requestAnimationFrame(update);
