// Integration tests: start the real server on a random port and talk to it like phones would.
process.env.QUIET = "1";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createGameServer } = require("../src/server.js");

let app, base, wsUrl;

test.before(async () => {
  app = createGameServer({ version: "test" });
  const port = await app.listen(0, "127.0.0.1");
  base = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}/ws`;
});
test.after(() => app.shutdown("tests done"));

// A small helper around Node's built-in WebSocket client.
function connect() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const inbox = [], waiters = [];
    ws.onmessage = e => {
      const msg = JSON.parse(e.data);
      const i = waiters.findIndex(w => w.match(msg));
      if (i >= 0) waiters.splice(i, 1)[0].resolve(msg); else inbox.push(msg);
    };
    ws.onopen = () => resolve({
      send: obj => ws.send(JSON.stringify(obj)),
      next: (match, ms = 4000) => new Promise((res, rej) => {
        const i = inbox.findIndex(match);
        if (i >= 0) return res(inbox.splice(i, 1)[0]);
        const timer = setTimeout(() => rej(new Error("timed out waiting for message")), ms);
        waiters.push({ match, resolve: m => { clearTimeout(timer); res(m); } });
      }),
      clear: () => { inbox.length = 0; },
      close: () => ws.close()
    });
    ws.onerror = reject;
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const state = (c, test = () => true) => { c.clear(); return c.next(m => m.type === "state" && test(m)); };

test("health check reports ok and the version", async () => {
  const body = await (await fetch(base + "/healthz")).json();
  assert.equal(body.status, "ok");
  assert.equal(body.version, "test");
});

test("serves the app: page, engine, manifest, icons, offline worker", async () => {
  const page = await fetch(base + "/");
  assert.match(await page.text(), /Abhi Racing/);
  for (const p of ["/shared/game.js", "/client.js", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"]) {
    assert.equal((await fetch(base + p)).status, 200, p);
  }
  const manifest = await (await fetch(base + "/manifest.webmanifest")).json();
  assert.equal(manifest.name, "Abhi Racing");
  const sw = await (await fetch(base + "/sw.js")).text();
  assert.match(sw, /abhi-racing-test/, "service worker cache is named after the build version");
});

test("blocks attempts to read files outside the public folder", async () => {
  const res = await fetch(base + "/..%2F..%2Fpackage.json");
  assert.ok(res.status === 403 || res.status === 404);
});

test("five-car room: host, friends, a computer car, laps and start", async () => {
  const host = await connect();
  host.send({ type: "create", name: "Abhi" });
  const { code, slot } = await host.next(m => m.type === "joined");
  assert.equal(slot, 0);

  const friends = [];
  for (const name of ["Ameer", "Roshan", "Ojas"]) {
    const f = await connect();
    f.send({ type: "join", code: code.toLowerCase(), name });
    await f.next(m => m.type === "joined");
    friends.push(f);
  }

  // A friend is not the host, so cannot start the race.
  friends[0].send({ type: "start" });
  assert.match((await friends[0].next(m => m.type === "error")).message, /Only the host/);

  host.send({ type: "addBot" });
  host.send({ type: "laps", laps: 2 });
  host.send({ type: "botLevel", level: "easy" });
  const lobby = await state(host, m => m.players.filter(Boolean).length === 5 && m.laps === 2);
  assert.equal(lobby.host, 0);
  assert.equal(lobby.botLevel, "easy");
  assert.equal(lobby.players.filter(p => p && p.bot).length, 1);

  // Room is now full.
  const sixth = await connect();
  sixth.send({ type: "join", code, name: "Late" });
  assert.match((await sixth.next(m => m.type === "error")).message, /full/);

  // The host removes the computer car to free a lane again.
  host.send({ type: "removeBot", slot: 4 });
  await state(host, m => m.players.filter(Boolean).length === 4);

  host.send({ type: "start" });
  await state(friends[2], m => m.phase === "countdown");
  await state(host, m => m.phase === "racing");

  // While racing, nobody new can join, even with a free lane.
  const late = await connect();
  late.send({ type: "join", code, name: "Late" });
  assert.match((await late.next(m => m.type === "error")).message, /race is running/);

  // A friend's gas pedal moves their car.
  const before = (await state(friends[1])).players[2];
  friends[1].send({ type: "input", keys: { up: true } });
  await sleep(700);
  const after = (await state(friends[1])).players[2];
  assert.ok(Math.hypot(after.x - before.x, after.y - before.y) > 30, "car should have moved");

  for (const c of [host, ...friends, sixth, late]) c.close();
});

test("host role passes to the next person when the host leaves", async () => {
  const a = await connect(), b = await connect();
  a.send({ type: "create", name: "First" });
  const { code } = await a.next(m => m.type === "joined");
  b.send({ type: "join", code, name: "Second" });
  await b.next(m => m.type === "joined");
  a.close();
  const s = await state(b, m => m.host === 1);
  assert.equal(s.players[0], null);
  b.send({ type: "addBot" });                                  // b is host now, so this works
  await state(b, m => m.players.some(p => p && p.bot));
  b.close();
});

test("joining a code that does not exist gives a clear error", async () => {
  const a = await connect();
  a.send({ type: "join", code: "ZZZZ" });
  assert.match((await a.next(m => m.type === "error")).message, /No room/);
  a.close();
});

test("a room with only computer cars left is closed", async () => {
  const a = await connect();
  a.send({ type: "create", name: "Solo" });
  const { code } = await a.next(m => m.type === "joined");
  a.send({ type: "addBot" });
  await state(a, m => m.players.some(p => p && p.bot));
  a.close();
  await sleep(200);
  assert.ok(!app.rooms.has(code));
});
