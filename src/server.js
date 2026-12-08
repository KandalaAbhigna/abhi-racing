/*
 * Abhi Racing server.
 *
 * One process does three jobs:
 *   1. Serves the web page (HTML, CSS, JS) over HTTP.
 *   2. Holds race rooms. Each room is a Race from shared/game.js with up to 5 cars
 *      (friends and computer cars). The first person in a room is the host.
 *   3. Runs every room 30 times a second and sends the new car positions to everyone in it.
 *
 * Container-friendly by design:
 *   - settings come from environment variables (PORT, APP_VERSION, MAX_ROOMS)
 *   - logs go to stdout as one JSON object per line
 *   - GET /healthz for Docker/Kubernetes health checks, GET /readyz for readiness
 *   - stops cleanly on SIGTERM (what `docker stop` and Kubernetes send)
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { acceptUpgrade } = require("./ws.js");
const { Race, TICK_RATE, MAX_PLAYERS } = require("./shared/game.js");

const PUBLIC_DIR = path.join(__dirname, "public");
const SHARED_FILE = path.join(__dirname, "shared", "game.js");
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";   // no I or O, they look like 1 and 0
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json", ".json": "application/json" };

function log(level, msg, extra = {}) {
  if (process.env.QUIET === "1") return;
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra }) + "\n");
}

function createGameServer(options = {}) {
  const version = options.version || process.env.APP_VERSION || "dev";
  const maxRooms = Number(options.maxRooms || process.env.MAX_ROOMS || 200);
  const rooms = new Map();          // code -> { code, race, conns: [conn|null x5], host: slot }
  const conns = new Set();
  let shuttingDown = false;
  const startedAt = Date.now();

  /* ---------- HTTP ---------- */
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (url.pathname === "/healthz") {
      return sendJson(res, 200, { status: "ok", version, uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        rooms: rooms.size, players: conns.size });
    }
    if (url.pathname === "/readyz") return sendJson(res, shuttingDown ? 503 : 200, { ready: !shuttingDown });
    if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); return res.end(); }

    let file;
    if (url.pathname === "/shared/game.js") file = SHARED_FILE;
    else {
      const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
      file = path.resolve(PUBLIC_DIR, rel);
      if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end("Forbidden"); }
    }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404, { "Content-Type": "text/plain" }); return res.end("Not found"); }
      // The offline cache is named after the build, so phones fetch fresh files after each release.
      if (path.basename(file) === "sw.js") data = Buffer.from(data.toString("utf8").replace("__VERSION__", version));
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream",
        "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
      res.end(req.method === "HEAD" ? undefined : data);
    });
  });

  function sendJson(res, code, body) {
    res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  }

  /* ---------- WebSocket ---------- */
  server.on("upgrade", (req, socket) => {
    if (new URL(req.url, "http://x").pathname !== "/ws" || shuttingDown) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    const conn = acceptUpgrade(req, socket);
    if (!conn) return;
    conn.room = null; conn.slot = -1; conn.msgCount = 0;
    conns.add(conn);
    conn.on("message", text => onMessage(conn, text));
    conn.on("close", () => { conns.delete(conn); leaveRoom(conn); });
  });

  const reply = (conn, obj) => conn.send(JSON.stringify(obj));

  function onMessage(conn, text) {
    if (++conn.msgCount > 120) return;               // simple flood guard: max 120 messages per second
    let msg;
    try { msg = JSON.parse(text); } catch { return reply(conn, { type: "error", message: "Bad message" }); }
    if (!msg || typeof msg !== "object") return;
    const room = conn.room, race = room && room.race;
    const isHost = room && room.host === conn.slot;
    const hostOnly = () => { if (!isHost) reply(conn, { type: "error", message: "Only the host can do that" }); return isHost; };

    switch (msg.type) {
      case "create": {
        if (rooms.size >= maxRooms) return reply(conn, { type: "error", message: "Server is full, try again soon" });
        leaveRoom(conn);
        const code = newCode();
        const fresh = { code, race: new Race(), conns: Array(MAX_PLAYERS).fill(null), host: 0, ticks: 0 };
        rooms.set(code, fresh);
        joinRoom(conn, fresh, msg.name);
        log("info", "room created", { room: code });
        break;
      }
      case "join": {
        const target = rooms.get(String(msg.code || "").toUpperCase().trim());
        if (!target) return reply(conn, { type: "error", message: "No room with that code" });
        if (target === room) return;
        if (target.race.isFull()) return reply(conn, { type: "error", message: "That room is full (5 cars)" });
        if (!target.race.canJoin()) return reply(conn, { type: "error", message: "A race is running. Try again when it finishes." });
        leaveRoom(conn);
        joinRoom(conn, target, msg.name);
        break;
      }
      case "input":
        if (race) race.setInput(conn.slot, msg.keys);
        break;
      case "laps":
        if (race && hostOnly()) race.setLaps(msg.laps);
        break;
      case "botLevel":
        if (race && hostOnly()) race.setBotLevel(String(msg.level));
        break;
      case "addBot":
        if (race && hostOnly() && race.addPlayer("", { bot: true }) === -1) reply(conn, { type: "error", message: "No free lane" });
        break;
      case "removeBot": {
        const p = race && race.players[msg.slot];
        if (p && p.bot && hostOnly() && (race.phase === "lobby" || race.phase === "finished")) race.removePlayer(msg.slot);
        break;
      }
      case "start":
        if (race && hostOnly() && !race.start()) reply(conn, { type: "error", message: "Can't start right now" });
        break;
      case "lobby":
        if (race && hostOnly() && race.phase === "finished") race.backToLobby();
        break;
      case "leave":
        leaveRoom(conn);
        break;
      default:
        reply(conn, { type: "error", message: "Unknown message" });
    }
  }

  function newCode() {
    let code;
    do { code = Array.from({ length: 4 }, () => CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)]).join(""); }
    while (rooms.has(code));
    return code;
  }

  function joinRoom(conn, room, name) {
    const slot = room.race.addPlayer(typeof name === "string" ? name : "");
    room.conns[slot] = conn;
    conn.room = room; conn.slot = slot;
    if (!room.conns[room.host]) room.host = slot;
    reply(conn, { type: "joined", code: room.code, slot });
    log("info", "player joined", { room: room.code, slot, players: room.race.count() });
  }

  function leaveRoom(conn) {
    const room = conn.room;
    if (!room) return;
    room.race.removePlayer(conn.slot);
    room.conns[conn.slot] = null;
    conn.room = null; conn.slot = -1;
    const humans = room.conns.findIndex(Boolean);
    if (humans === -1) { rooms.delete(room.code); log("info", "room closed", { room: room.code }); return; }
    if (!room.conns[room.host]) room.host = humans;        // hand the host role to the next person
  }

  /* ---------- game loop: 30 ticks per second ---------- */
  const dt = 1 / TICK_RATE;
  const tick = setInterval(() => {
    for (const room of rooms.values()) {
      room.race.step(dt);
      // In the lobby nothing moves, so 10 updates a second is plenty.
      if (++room.ticks % 3 !== 0 && (room.race.phase === "lobby" || room.race.phase === "finished")) continue;
      const events = room.race.events.length ? room.race.events : undefined;
      const state = JSON.stringify({ type: "state", code: room.code, host: room.host, events, ...room.race.snapshot() });
      for (const c of room.conns) if (c) c.send(state);
    }
  }, 1000 / TICK_RATE);

  const resetCounts = setInterval(() => { for (const c of conns) c.msgCount = 0; }, 1000);

  // Find dead connections (closed laptop lid, lost Wi-Fi) so their rooms free up.
  const heartbeat = setInterval(() => {
    for (const c of conns) { if (!c.alive) c.terminate(); else c.ping(); }
  }, 15000);
  for (const t of [tick, resetCounts, heartbeat]) t.unref();

  /* ---------- start / stop ---------- */
  function listen(port = Number(process.env.PORT || 8080), host = process.env.HOST || "0.0.0.0") {
    return new Promise(resolve => server.listen(port, host, () => {
      const addr = server.address();
      log("info", "server started", { port: addr.port, version });
      resolve(addr.port);
    }));
  }

  function shutdown(reason = "shutdown") {
    if (shuttingDown) return Promise.resolve();
    shuttingDown = true;
    log("info", "shutting down", { reason, players: conns.size });
    for (const c of conns) { reply(c, { type: "error", message: "Server is restarting. Please reconnect." }); c.close(1001, "server restarting"); }
    clearInterval(tick); clearInterval(resetCounts); clearInterval(heartbeat);
    return new Promise(resolve => {
      server.close(() => resolve());
      setTimeout(resolve, 5000).unref();
    });
  }

  return { server, listen, shutdown, rooms };
}

module.exports = { createGameServer };

// Started directly (`node src/server.js`), not imported by a test.
if (require.main === module) {
  const app = createGameServer();
  app.listen();
  for (const sig of ["SIGTERM", "SIGINT"]) {
    process.on(sig, async () => { await app.shutdown(sig); process.exit(0); });
  }
}
