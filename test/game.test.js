// Unit tests for the race engine. Run with: npm test  (Node's built-in test runner, nothing to install)
const test = require("node:test");
const assert = require("node:assert/strict");
const G = require("../src/shared/game.js");
const { Race, buildTrack, locate, pointAt, CAR, MAX_PLAYERS, LANE_WIDTH } = G;

const runFor = (race, seconds) => { for (let i = 0; i < seconds * 30; i++) race.step(1 / 30); };
const raceWith = (humans, bots = 0) => {
  const race = new Race();
  for (let i = 0; i < humans; i++) race.addPlayer("P" + (i + 1));
  for (let i = 0; i < bots; i++) race.addPlayer("", { bot: true });
  return race;
};
// Drive a car perfectly along the racing line (used to make a human finish quickly).
const autopilot = car => {
  const ahead = pointAt(new Race().track, car.s + 90);
  const want = Math.atan2(ahead.y - car.y, ahead.x - car.x);
  const d = G.wrapAngle(want - car.angle);
  return { up: true, left: d < -0.05, right: d > 0.05 };
};

test("big track: closed loop, never overlaps itself, corners wide enough for 5 lanes", () => {
  const t = buildTrack();
  assert.ok(t.length > 5000, "track should be long");
  assert.equal(t.half, (5 * LANE_WIDTH) / 2 + 6);
  for (let i = 0; i < t.pts.length; i += 2) {
    for (let j = i + 2; j < t.pts.length; j += 2) {
      const along = Math.min(t.cum[j] - t.cum[i], t.length - (t.cum[j] - t.cum[i]));
      if (along < t.half * 4) continue;
      const d = Math.hypot(t.pts[i][0] - t.pts[j][0], t.pts[i][1] - t.pts[j][1]);
      assert.ok(d > t.half * 2 + 20, `road overlaps near points ${i} and ${j}`);
    }
  }
  // the tightest bend must be wider than half the road, or the inside edge would fold over
  const N = t.pts.length;
  for (let i = 0; i < N; i++) {
    const a = t.pts[(i - 4 + N) % N], b = t.pts[i], c = t.pts[(i + 4) % N];
    const area = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    if (area < 1e-6) continue;
    const R = (Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(c[0] - b[0], c[1] - b[1]) * Math.hypot(a[0] - c[0], a[1] - c[1])) / (4 * area);
    assert.ok(R > t.half + 30, `corner at point ${i} is too tight (radius ${R.toFixed(0)})`);
  }
});

test("up to 5 cars; the 6th is refused", () => {
  const race = raceWith(2, 3);
  assert.equal(race.count(), 5);
  assert.equal(race.addPlayer("Late"), -1);
});

test("all 5 cars start side by side, one per lane, on the road", () => {
  const race = raceWith(5);
  race.start();
  const cars = race.cars;
  for (let i = 1; i < 5; i++) {
    const gap = Math.hypot(cars[i].x - cars[i - 1].x, cars[i].y - cars[i - 1].y);
    assert.ok(Math.abs(gap - LANE_WIDTH) < 2, "neighbouring cars are one lane apart");
  }
  for (const c of cars) assert.ok(locate(race.track, c.x, c.y).dist < race.track.half - CAR.radius);
});

test("the race only starts when the host starts it", () => {
  const race = raceWith(2);
  runFor(race, 2);
  assert.equal(race.phase, "lobby");
  assert.ok(race.start());
  assert.equal(race.phase, "countdown");
  runFor(race, 3.1);
  assert.equal(race.phase, "racing");
});

test("nobody can join while a race is running", () => {
  const race = raceWith(2);
  race.start();
  assert.equal(race.addPlayer("Late"), -1);
});

test("laps can be set from 1 to 5, only before a race", () => {
  const race = raceWith(1);
  race.setLaps(9); assert.equal(race.laps, 5);
  race.setLaps(0); assert.equal(race.laps, 1);
  race.setLaps(2); race.start(); race.setLaps(4);
  assert.equal(race.laps, 2);
});

test("cars cannot move during the countdown", () => {
  const race = raceWith(2);
  race.start();
  const x = race.cars[0].x;
  race.setInput(0, { up: true });
  runFor(race, 2);
  assert.equal(race.cars[0].x, x);
});

test("tilt steering value is accepted and clamped", () => {
  const race = raceWith(1);
  race.setInput(0, { up: true, steer: 7 });
  assert.equal(race.players[0].input.steer, 1);
  race.setInput(0, { up: true, steer: "left" });
  assert.equal(race.players[0].input.steer, null);
});

test("walls keep every car on the road", () => {
  const race = raceWith(5);
  race.start(); runFor(race, 3.1);
  for (let i = 0; i < 5; i++) race.setInput(i, { up: true, left: i % 2 === 0, right: i % 2 === 1 });
  for (let t = 0; t < 30 * 8; t++) {
    race.step(1 / 30);
    for (const c of race.cars) assert.ok(locate(race.track, c.x, c.y).dist <= race.track.half - CAR.radius + 0.01);
  }
});

test("driving backwards over the line does not count a lap", () => {
  const race = raceWith(2);
  race.start(); runFor(race, 3.1);
  const car = race.cars[1];
  let s = car.s;
  for (let i = 0; i < 800; i++) {
    s -= 8;
    const p = pointAt(race.track, s);
    car.x = p.x; car.y = p.y;
    race.step(1 / 30);
  }
  assert.ok(car.dist < 0);
  assert.equal(race.lapOf(car), 1);
});

test("computer cars drive a full race on their own, without getting stuck", () => {
  const race = raceWith(0, 5);
  race.setLaps(2);
  race.start();
  runFor(race, 3.1);
  let t = 0;
  while (race.phase === "racing" && t < 200) { race.step(1 / 30); t += 1 / 30; }
  // With no humans in the race it ends as soon as the first bot finishes.
  assert.equal(race.phase, "finished");
  const winner = race.cars[race.standings()[0]];
  assert.ok(winner.finishedAt < 80, `winner should take under 80 s for 2 laps (took ${winner.finishedAt.toFixed(1)})`);
  for (const c of race.cars) {
    assert.ok(c.dist > race.track.length * 1.5, `every bot should be past 1.5 laps (one was at ${(c.dist / race.track.length).toFixed(2)})`);
  }
});

test("a good human driver can beat the computer cars", () => {
  const race = raceWith(1, 4);
  race.setLaps(1);
  race.start(); runFor(race, 3.1);
  let t = 0;
  while (race.phase === "racing" && t < 120) { race.setInput(0, autopilot(race.cars[0])); race.step(1 / 30); t += 1 / 30; }
  assert.equal(race.standings()[0], 0, "player on a clean line should win");
});

test("race ends when every human has finished, with places for everyone", () => {
  const race = raceWith(1, 2);
  race.setLaps(1);
  race.start(); runFor(race, 3.1);
  let t = 0;
  while (race.phase === "racing" && t < 120) { race.setInput(0, autopilot(race.cars[0])); race.step(1 / 30); t += 1 / 30; }
  assert.equal(race.phase, "finished");
  const snap = race.snapshot();
  const places = snap.players.filter(Boolean).map(p => p.place).sort();
  assert.deepEqual(places, [1, 2, 3]);
});

test("everyone else gets a time limit after the winner finishes", () => {
  const race = raceWith(2);
  race.setLaps(1);
  race.start(); runFor(race, 3.1);
  let t = 0;
  while (race.cars[0].finishedAt === null && t < 120) { race.setInput(0, autopilot(race.cars[0])); race.step(1 / 30); t += 1 / 30; }
  assert.equal(race.phase, "racing", "player 2 is still driving");
  assert.ok(race.snapshot().finishIn > 0);
  runFor(race, G.FINISH_WINDOW + 1);
  assert.equal(race.phase, "finished");
});

test("cars bump instead of overlapping", () => {
  const race = raceWith(2);
  race.start(); runFor(race, 3.1);
  const [a, b] = race.cars;
  b.x = a.x + 5; b.y = a.y;
  race.step(1 / 30);
  assert.ok(Math.hypot(b.x - a.x, b.y - a.y) >= CAR.radius * 2 - 0.5);
});

test("if every human leaves mid-race, the room goes back to the lobby", () => {
  const race = raceWith(1, 2);
  race.start(); runFor(race, 4);
  race.removePlayer(0);
  assert.equal(race.phase, "lobby");
});

test("after a race, the host can start another with the same players", () => {
  const race = raceWith(1, 1);
  race.setLaps(1); race.start(); runFor(race, 3.1);
  race.phase = "finished";
  assert.ok(race.start());
  assert.equal(race.phase, "countdown");
  assert.ok(race.cars.filter(Boolean).every(c => c.finishedAt === null));
});

test("bot difficulty changes how fast computer cars drive", () => {
  const lap = level => {
    const race = raceWith(0, 1);
    race.setBotLevel(level); race.setLaps(1); race.start(); runFor(race, 3.1);
    let t = 0;
    while (race.phase === "racing" && t < 120) { race.step(1 / 30); t += 1 / 30; }
    return race.cars[1 - 1 + race.players.findIndex(Boolean)].finishedAt;
  };
  const easy = lap("easy"), hard = lap("hard");
  assert.ok(easy > hard + 2, `easy (${easy}) should be clearly slower than hard (${hard})`);
});
