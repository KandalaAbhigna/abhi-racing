/*
 * Abhi Racing: shared race engine.
 *
 * Runs in two places:
 *   - on the server (Node.js), where it is the referee for online races
 *   - in the phone/browser, for offline practice against computer cars
 *
 * No dependencies, no drawing, no network. It only answers:
 * "given the controls each driver is pressing, where is every car now?"
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api; // Node.js
  else root.RaceGame = api;                                              // browser
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  /* ---------- tuning ---------- */
  const MAX_PLAYERS = 5;
  const LANES = 5;
  const LANE_WIDTH = 40;
  const TRACK_HALF_WIDTH = (LANES * LANE_WIDTH) / 2 + 6;     // 106 px each side of the centre line
  const WORLD = { w: 2500, h: 1650 };
  const DEFAULT_LAPS = 3;
  const TICK_RATE = 30;               // simulation steps per second
  const COUNTDOWN = 3;                // seconds of 3-2-1
  const FINISH_WINDOW = 20;           // seconds the others get after the winner crosses the line
  const CAR = {
    radius: 13,
    accel: 300,
    brake: 520,
    reverseAccel: 180,
    maxSpeed: 360,
    maxReverse: 120,
    drag: 0.3,
    roll: 90,
    turnRate: 2.9,
    wallHeadOn: 0.6,                  // speed kept per tick when hitting a wall head-on
    wallSlide: 0.95                   // speed kept per tick while scraping along a wall
  };
  const COLORS = ["#ff7a1a", "#2f7bff", "#2ecc71", "#ffd23f", "#ff4fa3"];
  const COLOR_NAMES = ["Orange", "Blue", "Green", "Yellow", "Pink"];
  const BOT_LEVELS = { easy: [0.66, 0.74], normal: [0.8, 0.88], hard: [0.9, 0.97] };
  const BOT_NAMES = ["Turbo", "Nitro", "Blaze", "Comet", "Rocket", "Zippy", "Bolt", "Dash"];

  /* ---------- track ---------- */
  // Corners of the circuit (clockwise on screen). The first point is the start/finish line.
  const CONTROL = [
    [1000, 200], [1600, 190], [2050, 260], [2280, 520], [2250, 880], [2020, 1080], [1720, 1060],
    [1520, 900], [1270, 880], [1080, 1030], [990, 1300], [780, 1450], [460, 1420], [230, 1160],
    [210, 780], [330, 430], [600, 240]
  ];

  function catmullRom(p0, p1, p2, p3, t) {
    const t2 = t * t, t3 = t2 * t;
    const f = (a, b, c, d) =>
      0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
    return [f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])];
  }

  function buildTrack(control = CONTROL, samplesPerSegment = 24, half = TRACK_HALF_WIDTH) {
    const n = control.length, pts = [];
    for (let i = 0; i < n; i++) {
      const p0 = control[(i - 1 + n) % n], p1 = control[i], p2 = control[(i + 1) % n], p3 = control[(i + 2) % n];
      for (let k = 0; k < samplesPerSegment; k++) pts.push(catmullRom(p0, p1, p2, p3, k / samplesPerSegment));
    }
    const cum = [0];
    for (let i = 1; i <= pts.length; i++) {
      const a = pts[i - 1], b = pts[i % pts.length];
      cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    return { pts, cum, length: cum[pts.length], half };
  }

  // Closest point on the centre line: distance from it, which side, and position along the lap (s).
  function locate(track, x, y, hint) {
    const { pts, cum } = track, n = pts.length;
    let best = Infinity, bestI = 0;
    // With a hint (last known index) only search nearby; otherwise search everything.
    const from = hint === undefined ? 0 : hint - 12, to = hint === undefined ? n : hint + 13;
    for (let j = from; j < to; j++) {
      const i = ((j % n) + n) % n;
      const dx = pts[i][0] - x, dy = pts[i][1] - y, d = dx * dx + dy * dy;
      if (d < best) { best = d; bestI = i; }
    }
    let out = null;
    for (const i of [(bestI - 1 + n) % n, bestI]) {
      const a = pts[i], b = pts[(i + 1) % n];
      const vx = b[0] - a[0], vy = b[1] - a[1], len2 = vx * vx + vy * vy || 1;
      let t = ((x - a[0]) * vx + (y - a[1]) * vy) / len2;
      t = Math.max(0, Math.min(1, t));
      const px = a[0] + vx * t, py = a[1] + vy * t, d = Math.hypot(x - px, y - py);
      if (!out || d < out.dist) out = { dist: d, px, py, s: cum[i] + t * Math.sqrt(len2), tx: vx, ty: vy, index: bestI };
    }
    return out;
  }

  function pointAt(track, s) {
    const { pts, cum, length } = track, n = pts.length;
    s = ((s % length) + length) % length;
    let lo = 0, hi = n - 1;                       // binary search for the segment holding s
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (cum[mid] <= s) lo = mid; else hi = mid - 1; }
    const i = lo, a = pts[i], b = pts[(i + 1) % n], seg = cum[i + 1] - cum[i] || 1, t = (s - cum[i]) / seg;
    return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  }

  const wrapAngle = a => Math.atan2(Math.sin(a), Math.cos(a));
  const clean = (name, fallback) => (String(name || "").replace(/\s+/g, " ").trim().slice(0, 14) || fallback);

  /* ---------- race ---------- */
  class Race {
    constructor(opts = {}) {
      this.track = opts.track || buildTrack();
      this.laps = DEFAULT_LAPS;
      this.botLevel = "normal";
      this.players = Array(MAX_PLAYERS).fill(null);
      this.cars = Array(MAX_PLAYERS).fill(null);
      this.phase = "lobby";      // lobby -> countdown -> racing -> finished -> lobby ...
      this.clock = 0;
      this.countdown = COUNTDOWN;
      this.finishDeadline = null;
      this.events = [];          // things the screen may want to react to (bumps, finishes)
      this.touching = new Set();
      this.seed = opts.seed || 12345;
    }

    rand() { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }

    count() { return this.players.filter(Boolean).length; }
    humans() { return this.players.filter(p => p && !p.bot).length; }
    isFull() { return this.count() >= MAX_PLAYERS; }
    canJoin() { return !this.isFull() && (this.phase === "lobby" || this.phase === "finished"); }

    addPlayer(name, opts = {}) {
      if (!this.canJoin()) return -1;
      const slot = this.players.indexOf(null);
      const bot = !!opts.bot;
      const fallback = bot ? this.botName() : COLOR_NAMES[slot];
      this.players[slot] = {
        name: clean(name, fallback), bot, input: {},
        brain: bot ? { bias: (this.rand() - 0.5) * 80, luck: this.rand(), skill: 0, stuck: 0, reverse: 0 } : null
      };
      this.cars[slot] = this.makeCar(slot);
      this.applyBotLevel();
      return slot;
    }

    setBotLevel(level) {
      if (!BOT_LEVELS[level] || (this.phase !== "lobby" && this.phase !== "finished")) return;
      this.botLevel = level;
      this.applyBotLevel();
    }

    applyBotLevel() {
      const [lo, hi] = BOT_LEVELS[this.botLevel];
      for (const p of this.players) if (p && p.bot) p.brain.skill = lo + (hi - lo) * p.brain.luck;
    }

    botName() {
      const used = new Set(this.players.filter(Boolean).map(p => p.name));
      return BOT_NAMES.find(n => !used.has(n)) || "Bot";
    }

    removePlayer(slot) {
      if (!this.players[slot]) return;
      this.players[slot] = null;
      this.cars[slot] = null;
      if (this.phase !== "lobby" && this.humans() === 0) this.backToLobby();
      else this.checkFinished();
    }

    setLaps(n) {
      if (this.phase !== "lobby" && this.phase !== "finished") return;
      const v = Number(n);
      this.laps = Number.isFinite(v) ? Math.max(1, Math.min(5, Math.round(v))) : DEFAULT_LAPS;
    }

    setInput(slot, keys) {
      const p = this.players[slot];
      if (!p || p.bot || !keys || typeof keys !== "object") return;
      p.input = { up: !!keys.up, down: !!keys.down, left: !!keys.left, right: !!keys.right,
        steer: typeof keys.steer === "number" && isFinite(keys.steer) ? Math.max(-1, Math.min(1, keys.steer)) : null };
    }

    // Five cars side by side, one per lane, just behind the start line.
    makeCar(slot) {
      const start = pointAt(this.track, this.track.length - 60);
      const offset = (slot - (LANES - 1) / 2) * LANE_WIDTH;
      const nx = -Math.sin(start.angle), ny = Math.cos(start.angle);
      const x = start.x + nx * offset, y = start.y + ny * offset;
      const loc = locate(this.track, x, y);
      return { x, y, angle: start.angle, speed: 0, s: loc.s, index: loc.index,
        dist: loc.s - this.track.length, finishedAt: null, wallHit: false };
    }

    start() {
      if ((this.phase !== "lobby" && this.phase !== "finished") || this.count() === 0) return false;
      this.cars = this.players.map((p, i) => (p ? this.makeCar(i) : null));
      for (const p of this.players) if (p) { p.input = {}; if (p.brain) { p.brain.stuck = 0; p.brain.reverse = 0; } }
      this.phase = "countdown"; this.countdown = COUNTDOWN; this.clock = 0; this.finishDeadline = null;
      this.touching = new Set();
      return true;
    }

    backToLobby() {
      this.phase = "lobby"; this.clock = 0; this.countdown = COUNTDOWN; this.finishDeadline = null;
      this.cars = this.players.map((p, i) => (p ? this.makeCar(i) : null));
    }

    step(dt = 1 / TICK_RATE) {
      this.events.length = 0;
      if (this.phase === "countdown") {
        this.countdown -= dt;
        if (this.countdown <= 0) { this.phase = "racing"; this.countdown = 0; }
        return;
      }
      if (this.phase !== "racing") return;
      this.clock += dt;
      this.cars.forEach((car, i) => {
        if (!car) return;
        const p = this.players[i];
        const input = p.bot ? this.botDrive(car, p.brain, dt) : p.input;
        this.moveCar(car, input, dt, i);
      });
      this.bumpCars();
      this.cars.forEach((car, i) => {
        if (!car || car.finishedAt !== null) return;
        if (car.dist >= this.laps * this.track.length) {
          car.finishedAt = this.clock;
          this.events.push({ type: "finish", slot: i });
          if (this.finishDeadline === null) this.finishDeadline = this.clock + FINISH_WINDOW;
        }
      });
      this.checkFinished();
    }

    checkFinished() {
      if (this.phase !== "racing") return;
      const live = this.cars.map((c, i) => c && { c, p: this.players[i] }).filter(Boolean);
      const humansLeft = live.some(o => !o.p.bot && o.c.finishedAt === null);
      const anyoneLeft = live.some(o => o.c.finishedAt === null);
      const timeUp = this.finishDeadline !== null && this.clock >= this.finishDeadline;
      if (live.length && (!anyoneLeft || (!humansLeft && this.finishDeadline !== null) || timeUp)) this.phase = "finished";
    }

    moveCar(car, input, dt, slot) {
      if (car.finishedAt !== null) input = car.coast || (car.coast = {});
      const c = CAR;
      if (input.up) car.speed += c.accel * dt;
      if (input.down) car.speed -= (car.speed > 0 ? c.brake : c.reverseAccel) * dt;
      if (!input.up && !input.down) {
        const r = c.roll * dt;
        car.speed = Math.abs(car.speed) <= r ? 0 : car.speed - Math.sign(car.speed) * r;
      }
      car.speed -= car.speed * c.drag * dt;
      car.speed = Math.max(-c.maxReverse, Math.min(c.maxSpeed, car.speed));

      // Analog steering (tilt) if given, otherwise left/right buttons.
      const steer = typeof input.steer === "number" ? input.steer : (input.right ? 1 : 0) - (input.left ? 1 : 0);
      const grip = Math.max(-1, Math.min(1, car.speed / 110));
      car.angle = wrapAngle(car.angle + steer * c.turnRate * grip * dt);

      car.x += Math.cos(car.angle) * car.speed * dt;
      car.y += Math.sin(car.angle) * car.speed * dt;
      this.keepOnTrack(car, slot);
    }

    keepOnTrack(car, slot) {
      let loc = locate(this.track, car.x, car.y, car.index);
      if (loc.dist > this.track.half * 2) loc = locate(this.track, car.x, car.y);   // lost track of where we are
      car.index = loc.index;
      const limit = this.track.half - CAR.radius;
      car.wallHit = false;
      if (loc.dist > limit) {
        const k = limit / loc.dist;
        car.x = loc.px + (car.x - loc.px) * k;
        car.y = loc.py + (car.y - loc.py) * k;
        const tl = Math.hypot(loc.tx, loc.ty) || 1;
        let tx = loc.tx / tl, ty = loc.ty / tl;
        let along = Math.cos(car.angle) * tx + Math.sin(car.angle) * ty;
        if (along < 0) { tx = -tx; ty = -ty; along = -along; }
        car.angle += wrapAngle(Math.atan2(ty, tx) - car.angle) * 0.35;
        const before = car.speed;
        car.speed *= CAR.wallHeadOn + (CAR.wallSlide - CAR.wallHeadOn) * along;
        car.wallHit = true;
        if (before - car.speed > 40 && slot !== undefined) this.events.push({ type: "wall", slot });
      }
      const L = this.track.length;
      let delta = loc.s - car.s;
      if (delta > L / 2) delta -= L;
      if (delta < -L / 2) delta += L;
      car.dist += delta;
      car.s = loc.s;
    }

    bumpCars() {
      const min = CAR.radius * 2;
      for (let i = 0; i < MAX_PLAYERS; i++) for (let j = i + 1; j < MAX_PLAYERS; j++) {
        const a = this.cars[i], b = this.cars[j];
        if (!a || !b) continue;
        const key = i * 10 + j, dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
        if (d === 0 || d >= min + 1) { this.touching.delete(key); continue; }
        if (d >= min) continue;
        const push = (min - d) / 2, ux = dx / d, uy = dy / d;
        a.x -= ux * push; a.y -= uy * push;
        b.x += ux * push; b.y += uy * push;
        if (!this.touching.has(key)) {               // a bump costs speed once, not every tick
          a.speed *= 0.85; b.speed *= 0.85;
          this.events.push({ type: "bump", slot: i }, { type: "bump", slot: j });
        }
        this.touching.add(key);
        this.keepOnTrack(a); this.keepOnTrack(b);
      }
    }

    /* ---------- computer drivers ---------- */
    botDrive(car, brain, dt) {
      // Get unstuck: if barely moving for a while, back up for a moment.
      if (brain.reverse > 0) { brain.reverse -= dt; return { down: true, steer: brain.reverseSteer }; }
      brain.stuck = Math.abs(car.speed) < 25 ? brain.stuck + dt : 0;
      if (brain.stuck > 1.2) { brain.stuck = 0; brain.reverse = 0.7; brain.reverseSteer = this.rand() < 0.5 ? -1 : 1; }

      // Drift slowly between lanes so bots do not drive in a perfect line.
      brain.bias += (this.rand() - 0.5) * 30 * dt;
      brain.bias = Math.max(-60, Math.min(60, brain.bias));

      const look = 110 + Math.max(0, car.speed) * 0.35;
      const target = pointAt(this.track, car.s + look);
      const nx = -Math.sin(target.angle), ny = Math.cos(target.angle);
      let tx = target.x + nx * brain.bias, ty = target.y + ny * brain.bias;

      // Move over if another car is just ahead in the same lane.
      for (const other of this.cars) {
        if (!other || other === car) continue;
        const ahead = other.dist - car.dist;
        if (ahead > 0 && ahead < 90 && Math.hypot(other.x - car.x, other.y - car.y) < 45) {
          brain.bias += (brain.bias > 0 ? -1 : 1) * 120 * dt;
        }
      }
      const want = Math.atan2(ty - car.y, tx - car.x);
      const diff = wrapAngle(want - car.angle);
      const steer = Math.max(-1, Math.min(1, diff * 2.5));

      // Slow down for sharp corners coming up.
      const here = pointAt(this.track, car.s), far = pointAt(this.track, car.s + 260);
      const bend = Math.abs(wrapAngle(far.angle - here.angle));
      const cap = CAR.maxSpeed * brain.skill * (bend > 1.0 ? 0.62 : bend > 0.6 ? 0.8 : 1);
      return { up: car.speed < cap, down: car.speed > cap + 40, steer };
    }

    /* ---------- results ---------- */
    standings() {
      return this.cars
        .map((c, i) => c && { slot: i, done: c.finishedAt, dist: c.dist })
        .filter(Boolean)
        .sort((a, b) => (a.done ?? Infinity) - (b.done ?? Infinity) || b.dist - a.dist)
        .map(o => o.slot);
    }

    lapOf(car) {
      return Math.max(1, Math.min(this.laps, Math.floor(car.dist / this.track.length) + 1));
    }

    // Small, JSON-friendly picture of the race, sent to every player 30 times a second.
    snapshot() {
      const r = n => Math.round(n * 10) / 10;
      const order = this.standings();
      return {
        phase: this.phase,
        laps: this.laps,
        botLevel: this.botLevel,
        clock: r(this.clock),
        countdown: r(this.countdown),
        finishIn: this.finishDeadline === null ? null : Math.max(0, Math.ceil(this.finishDeadline - this.clock)),
        players: this.players.map((p, i) => {
          if (!p) return null;
          const c = this.cars[i];
          return {
            name: p.name, color: COLORS[i], bot: p.bot,
            x: r(c.x), y: r(c.y), a: Math.round(c.angle * 1000) / 1000, v: Math.round(c.speed),
            lap: this.lapOf(c), dist: Math.round(c.dist), place: order.indexOf(i) + 1,
            done: c.finishedAt === null ? null : r(c.finishedAt)
          };
        })
      };
    }
  }

  return { Race, buildTrack, locate, pointAt, wrapAngle, WORLD, TICK_RATE, CAR, COLORS, COLOR_NAMES,
    CONTROL, TRACK_HALF_WIDTH, LANES, LANE_WIDTH, MAX_PLAYERS, DEFAULT_LAPS, FINISH_WINDOW, BOT_LEVELS };
});
