/*
 * Abhi Racing: the phone/browser app.
 *
 *   Home screen   a computer race runs behind the menu (attract mode)
 *   Online        send your controls to the server, draw the cars it sends back
 *   Practice      run the same engine (shared/game.js) on the phone, against computer cars
 *
 * Every frame is drawn from "snapshots" of the race. We keep the last few and blend
 * between them, so 30 updates a second look smooth on 60 or 120 Hz screens.
 */
(() => {
  "use strict";
  const G = window.RaceGame;
  const DEMO = !!window.CC_DEMO;            // single-file demo build: no server
  const $ = id => document.getElementById(id);
  const cv = $("cv"), ctx = cv.getContext("2d");
  const DT = 1 / G.TICK_RATE;
  const track = G.buildTrack();
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const esc = t => String(t).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = sec => `${Math.floor(sec / 60)}:${(sec % 60).toFixed(1).padStart(4, "0")}`;
  const ordinal = n => n + (["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10] || "th");
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  };

  /* =================== settings =================== */
  const DEFAULTS = { controls: "buttons", tiltSens: 1, tiltInvert: false, autoGas: false, swap: false, btnSize: "normal",
    sound: true, vibrate: true, zoom: "normal", minimap: true, names: true, quality: "high", units: "kmh" };
  let settings = { ...DEFAULTS, ...store.get("abhi-settings", {}) };
  const practice = { pBots: 3, pLaps: 3, pLevel: "normal", ...store.get("abhi-practice", {}) };

  function saveSettings() { store.set("abhi-settings", settings); applySettings(); }

  function applySettings() {
    const c = $("controls");
    c.classList.toggle("swap", settings.swap);
    c.classList.toggle("large", settings.btnSize === "large");
    $("steerPads").style.visibility = settings.controls === "tilt" ? "hidden" : "";
    $("gasPad").hidden = settings.autoGas;
    $("tiltRow").hidden = $("calRow").hidden = $("invRow").hidden = settings.controls !== "tilt";
    $("tiltSens").value = settings.tiltSens;
    for (const seg of document.querySelectorAll("#settings .seg[data-set]")) markSeg(seg, settings[seg.dataset.set]);
    for (const box of document.querySelectorAll("#settings input[type=checkbox][data-set]")) box.checked = !!settings[box.dataset.set];
    if (settings.controls === "tilt") startTilt(); else stopTilt();
    resize();
  }

  function markSeg(seg, value) { for (const b of seg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.v === value)); }

  // Settings panel wiring
  for (const seg of document.querySelectorAll("#settings .seg[data-set]")) {
    seg.addEventListener("click", async e => {
      const b = e.target.closest("button"); if (!b) return;
      if (seg.dataset.set === "controls" && b.dataset.v === "tilt" && !(await askTiltPermission())) {
        toast("Tilt steering needs a phone with a motion sensor (and permission to use it).");
        return;
      }
      settings[seg.dataset.set] = b.dataset.v; saveSettings();
    });
  }
  for (const box of document.querySelectorAll("#settings input[type=checkbox][data-set]")) {
    box.addEventListener("change", () => { settings[box.dataset.set] = box.checked; saveSettings(); });
  }
  $("tiltSens").addEventListener("input", e => { settings.tiltSens = Number(e.target.value); saveSettings(); });
  $("calibrate").onclick = () => { calibrateTilt(); toast(tilt.ok ? "Tilt centred." : "No tilt reading yet. Move the phone a little."); };
  $("resetSettings").onclick = () => { settings = { ...DEFAULTS }; saveSettings(); toast("Settings reset."); };
  const openSettings = () => { $("settings").hidden = false; $("closeSettings").focus(); };
  $("openSettings").onclick = openSettings;
  $("menuSettings").onclick = openSettings;
  $("closeSettings").onclick = () => { $("settings").hidden = true; };
  $("settings").addEventListener("click", e => { if (e.target.id === "settings") $("settings").hidden = true; });

  /* =================== small UI helpers =================== */
  let toastTimer;
  function toast(text, ms = 2600) {
    const t = $("toast"); t.textContent = text; t.classList.add("on");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("on"), ms);
  }
  function showScreen(id) {
    for (const s of ["home", "room", "race"]) $(s).hidden = s !== id;
    $("top").hidden = id === "race";
    view = id;
    if (id === "race") requestWake(); else releaseWake();
  }
  function setStatus(text, on) { const el = $("status"); el.hidden = !text; el.textContent = text; el.classList.toggle("on", !!on); }

  // Steppers and segmented buttons on home (practice) and room (host settings)
  function wireStepper(el, get, set) {
    const [minus, out, plus] = [el.children[0], el.querySelector("output"), el.children[2]];
    const min = +el.dataset.min, max = +el.dataset.max;
    const render = () => { const v = get(); out.textContent = v; minus.disabled = v <= min; plus.disabled = v >= max; };
    minus.onclick = () => { set(clamp(get() - 1, min, max)); render(); };
    plus.onclick = () => { set(clamp(get() + 1, min, max)); render(); };
    render();
    return render;
  }
  function wireSeg(el, get, set) {
    const render = () => markSeg(el, get());
    el.addEventListener("click", e => { const b = e.target.closest("button"); if (b) { set(b.dataset.v); render(); } });
    render();
    return render;
  }
  const savePractice = () => store.set("abhi-practice", practice);
  wireStepper(document.querySelector('[data-key="pBots"]'), () => practice.pBots, v => { practice.pBots = v; savePractice(); });
  wireStepper(document.querySelector('[data-key="pLaps"]'), () => practice.pLaps, v => { practice.pLaps = v; savePractice(); });
  wireSeg(document.querySelector('[data-key="pLevel"]'), () => practice.pLevel, v => { practice.pLevel = v; savePractice(); });
  let roomState = null;
  const renderRoomLaps = wireStepper(document.querySelector('[data-key="rLaps"]'), () => (roomState ? roomState.laps : 3), v => send({ type: "laps", laps: v }));
  const renderRoomLevel = wireSeg(document.querySelector('[data-key="rLevel"]'), () => (roomState ? roomState.botLevel : "normal"), v => send({ type: "botLevel", level: v }));

  /* =================== sound =================== */
  const audio = { ctx: null, gain: null, osc: null };
  function audioInit() {
    if (audio.ctx) { if (audio.ctx.state === "suspended") audio.ctx.resume(); return; }
    try {
      const A = window.AudioContext || window.webkitAudioContext;
      audio.ctx = new A();
      audio.osc = audio.ctx.createOscillator(); audio.osc.type = "sawtooth";
      const filter = audio.ctx.createBiquadFilter(); filter.type = "lowpass"; filter.frequency.value = 700;
      audio.gain = audio.ctx.createGain(); audio.gain.gain.value = 0;
      audio.osc.connect(filter).connect(audio.gain).connect(audio.ctx.destination);
      audio.osc.start();
    } catch (e) { audio.ctx = null; }
  }
  document.addEventListener("pointerdown", audioInit, { passive: true });
  document.addEventListener("keydown", audioInit);
  function engineSound(speed, on) {
    if (!audio.ctx) return;
    const t = audio.ctx.currentTime;
    audio.gain.gain.setTargetAtTime(on && settings.sound ? 0.035 + Math.abs(speed) / 9000 : 0, t, 0.08);
    audio.osc.frequency.setTargetAtTime(48 + Math.abs(speed) * 0.32, t, 0.05);
  }
  function beep(freq, dur = 0.12, type = "square", vol = 0.08) {
    if (!audio.ctx || !settings.sound) return;
    const t = audio.ctx.currentTime, o = audio.ctx.createOscillator(), g = audio.ctx.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(audio.ctx.destination); o.start(t); o.stop(t + dur + 0.02);
  }
  function buzz(pattern) { if (settings.vibrate && navigator.vibrate) try { navigator.vibrate(pattern); } catch (e) {} }

  /* =================== screen wake lock =================== */
  let wake = null;
  async function requestWake() {
    try { if ("wakeLock" in navigator && !wake && document.visibilityState === "visible") { wake = await navigator.wakeLock.request("screen"); wake.addEventListener("release", () => { wake = null; }); } } catch (e) {}
  }
  function releaseWake() { try { if (wake) wake.release(); } catch (e) {} wake = null; }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && view === "race") requestWake();
    if (document.visibilityState === "hidden" && mode === "practice" && local && local.race.phase === "racing") openMenu();
  });

  /* =================== controls: keyboard, touch, tilt =================== */
  const kb = { up: false, down: false, left: false, right: false };
  const touch = { up: false, down: false, left: false, right: false };
  const KEYS = { ArrowUp: "up", KeyW: "up", ArrowDown: "down", KeyS: "down", Space: "down",
    ArrowLeft: "left", KeyA: "left", ArrowRight: "right", KeyD: "right" };
  function onKey(e, down) {
    if (e.target.closest && e.target.closest("input")) return;
    const k = KEYS[e.code];
    if (!k || view !== "race") return;
    e.preventDefault();
    kb[k] = down;
  }
  addEventListener("keydown", e => {
    if (e.code === "Escape" && view === "race") { $("menu").hidden ? openMenu() : closeMenu(); return; }
    onKey(e, true);
  });
  addEventListener("keyup", e => onKey(e, false));
  addEventListener("blur", () => { for (const k in kb) kb[k] = touch[k] = false; });

  // Touch pedals: each finger is tracked, and can slide from one button to another.
  const fingers = new Map();
  const padAt = (x, y) => { const el = document.elementFromPoint(x, y); const b = el && el.closest && el.closest(".pad"); return b && b.offsetParent && b.closest("#controls") ? b : null; };
  function syncTouch() {
    for (const k in touch) touch[k] = false;
    for (const b of fingers.values()) if (b) touch[b.dataset.k] = true;
    for (const pad of document.querySelectorAll("#controls .pad")) pad.classList.toggle("on", touch[pad.dataset.k]);
  }
  const ctl = $("controls");
  ctl.addEventListener("pointerdown", e => { e.preventDefault(); try { ctl.setPointerCapture(e.pointerId); } catch (x) {} fingers.set(e.pointerId, padAt(e.clientX, e.clientY)); syncTouch(); });
  ctl.addEventListener("pointermove", e => { if (fingers.has(e.pointerId)) { fingers.set(e.pointerId, padAt(e.clientX, e.clientY)); syncTouch(); } });
  for (const ev of ["pointerup", "pointercancel"]) ctl.addEventListener(ev, e => { fingers.delete(e.pointerId); syncTouch(); });
  ctl.addEventListener("contextmenu", e => e.preventDefault());

  // Tilt steering: uses gravity, measured relative to how you hold the phone when you calibrate.
  const tilt = { ok: false, angle: 0, zero: null, value: 0, on: false };
  function needsPermission() { return typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function"; }
  async function askTiltPermission() {
    if (typeof DeviceMotionEvent === "undefined") return false;
    if (!needsPermission()) return matchMedia("(pointer:coarse)").matches;
    try { return (await DeviceMotionEvent.requestPermission()) === "granted"; } catch (e) { return false; }
  }
  function onMotion(e) {
    const g = e.accelerationIncludingGravity;
    if (!g || g.x == null) return;
    const ang = ((screen.orientation && screen.orientation.angle) ?? window.orientation ?? 0) * Math.PI / 180;
    const sx = g.x * Math.cos(ang) - g.y * Math.sin(ang), sy = g.x * Math.sin(ang) + g.y * Math.cos(ang);
    if (Math.hypot(sx, sy) < 2) return;                  // phone lying flat: no clear steering angle
    tilt.angle = Math.atan2(sy, sx); tilt.ok = true;
    if (tilt.zero === null) tilt.zero = tilt.angle;
    let deg = G.wrapAngle(tilt.angle - tilt.zero) * 180 / Math.PI;
    if (settings.tiltInvert) deg = -deg;
    deg = Math.abs(deg) < 2 ? 0 : deg - Math.sign(deg) * 2;
    tilt.value = clamp((deg * settings.tiltSens) / 24, -1, 1);
  }
  function startTilt() { if (!tilt.on && typeof window.DeviceMotionEvent !== "undefined") { addEventListener("devicemotion", onMotion); tilt.on = true; } }
  function stopTilt() { if (tilt.on) { removeEventListener("devicemotion", onMotion); tilt.on = false; } tilt.value = 0; }
  function calibrateTilt() { if (tilt.ok) tilt.zero = tilt.angle; }
  async function ensureTilt() { if (settings.controls === "tilt" && needsPermission()) await askTiltPermission(); }

  function currentControls() {
    const k = { up: kb.up || touch.up, down: kb.down || touch.down, left: kb.left || touch.left, right: kb.right || touch.right, steer: null };
    if (settings.autoGas) k.up = !k.down;
    if (settings.controls === "tilt" && tilt.ok && !kb.left && !kb.right) k.steer = Math.round(tilt.value * 20) / 20;
    return k;
  }

  /* =================== app state =================== */
  let view = "home";
  let mode = "home";                       // home | online | practice
  let ws = null, mySlot = -1, roomCode = null, lastSent = "", lastSentAt = 0;
  let local = null;                        // { race, acc, last, kind: "attract" | "practice", paused, restartAt }
  let snaps = [];
  let lastPhase = null, lastCount = null;

  /* =================== home screen =================== */
  $("name").value = store.get("abhi-name", "");
  const myName = () => { const n = $("name").value.trim(); store.set("abhi-name", n); return n; };
  const preset = new URLSearchParams(location.search).get("room");
  if (preset) { $("code").value = preset.toUpperCase().slice(0, 4); setTimeout(() => toast(`Enter your name and tap Join to race in room ${$("code").value}.`, 4000), 400); }
  if (DEMO) { $("online").hidden = true; setStatus("Offline demo"); }
  if (matchMedia("(pointer:coarse)").matches) $("keysHint").hidden = true;
  const err = text => { $("err").textContent = text || ""; };

  $("create").onclick = async () => { err(""); await ensureTilt(); connect(() => send({ type: "create", name: myName() })); };
  $("join").onclick = async () => {
    const code = $("code").value.trim().toUpperCase();
    if (!/^[A-Z]{4}$/.test(code)) return err("Room codes are 4 letters, like KQPX.");
    err(""); await ensureTilt(); connect(() => send({ type: "join", code, name: myName() }));
  };
  $("code").addEventListener("keydown", e => { if (e.key === "Enter") $("join").click(); });
  $("practice").onclick = async () => { err(""); await ensureTilt(); startPractice(); };

  function goHome(message) {
    if (ws && mode === "online") send({ type: "leave" });
    mode = "home"; mySlot = -1; roomCode = null; roomState = null; snaps = []; lastLobbyKey = "";
    $("results").hidden = true; $("menu").hidden = true;
    startAttract();
    showScreen("home");
    if (message) err(message);
    try { history.replaceState(null, "", location.pathname); } catch (e) {}
  }

  /* =================== install as an app =================== */
  let installEvent = null;
  addEventListener("beforeinstallprompt", e => { e.preventDefault(); installEvent = e; $("install").hidden = false; });
  $("install").onclick = async () => {
    if (!installEvent) return;
    installEvent.prompt();
    try { await installEvent.userChoice; } catch (e) {}
    installEvent = null; $("install").hidden = true;
  };
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  if (/iPhone|iPad|iPod/.test(navigator.userAgent) && !standalone && !DEMO) $("iosHint").hidden = false;
  if (!DEMO && "serviceWorker" in navigator && location.protocol !== "file:") {
    addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
  }

  /* =================== online =================== */
  function connect(then) {
    if (ws && ws.readyState === 1) return then();
    if (ws) { ws.onclose = null; ws.close(); }
    setStatus("Connecting…");
    const proto = location.protocol === "https:" ? "wss" : "ws";
    try { ws = new WebSocket(`${proto}://${location.host}/ws`); }
    catch (e) { setStatus(""); return err("Online play needs the game server. Practice works offline."); }
    ws.onopen = () => { setStatus("Online", true); then(); };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (x) { return; } onServer(m); };
    ws.onerror = () => err(navigator.onLine ? "Could not reach the game server." : "You are offline. Practice still works.");
    ws.onclose = () => {
      ws = null; setStatus("");
      if (mode === "online") goHome("Lost connection to the server.");
    };
  }
  function send(obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }

  function onServer(m) {
    if (m.type === "joined") {
      stopLocal();
      mode = "online"; mySlot = m.slot; roomCode = m.code; snaps = []; lastSent = ""; lastPhase = null;
      $("roomCode").textContent = m.code;
      try { history.replaceState(null, "", `?room=${m.code}`); } catch (e) {}
      showScreen("room");
    } else if (m.type === "state" && mode === "online") {
      roomState = m;
      pushSnap(m);
      onState(m);
      if (m.events) for (const ev of m.events) feel(ev);
    } else if (m.type === "error") {
      if (mode === "online") toast(m.message); else err(m.message);
    }
  }

  function sendControls(now) {
    if (mode !== "online" || !roomState || (roomState.phase !== "racing" && roomState.phase !== "countdown")) return;
    const k = JSON.stringify(currentControls());
    if (k !== lastSent || now - lastSentAt > 500) { lastSent = k; lastSentAt = now; send({ type: "input", keys: JSON.parse(k) }); }
  }

  $("share").onclick = async () => {
    const url = `${location.origin}${location.pathname}?room=${roomCode}`;
    const text = `Race me on Abhi Racing! Room code ${roomCode}`;
    try {
      if (navigator.share) { await navigator.share({ title: "Abhi Racing", text, url }); return; }
      await navigator.clipboard.writeText(`${text}: ${url}`); toast("Invite link copied. Paste it to your friends.");
    } catch (e) { if (e && e.name !== "AbortError") toast(url, 6000); }
  };
  $("leaveRoom").onclick = () => goHome();
  $("start").onclick = async () => { await ensureTilt(); send({ type: "start" }); };

  /* =================== practice and attract mode =================== */
  function startLocal(kind, setup) {
    const race = new G.Race({ seed: Math.floor(Math.random() * 1e9) + 1 });
    setup(race);
    race.start();
    local = { race, acc: 0, last: performance.now(), kind, paused: false, restartAt: null };
    snaps = []; lastPhase = null;
    pushSnap(race.snapshot());
  }
  function stopLocal() { local = null; }
  function startAttract() {
    startLocal("attract", race => { for (let i = 0; i < 5; i++) race.addPlayer("", { bot: true }); race.setLaps(1); race.setBotLevel("normal"); });
  }
  function startPractice() {
    mode = "practice"; mySlot = 0;
    startLocal("practice", race => {
      race.addPlayer(myName() || "You");
      for (let i = 0; i < practice.pBots; i++) race.addPlayer("", { bot: true });
      race.setLaps(practice.pLaps); race.setBotLevel(practice.pLevel);
    });
    $("results").hidden = true;
    showScreen("race");
    onState(local.race.snapshot());
  }
  function stepLocal(now) {
    const L = local;
    const elapsed = Math.min((now - L.last) / 1000, 0.25);
    L.last = now;
    if (L.paused) return;
    L.acc += elapsed;
    while (L.acc >= DT) {
      if (L.kind === "practice") L.race.setInput(0, currentControls());
      L.race.step(DT);
      L.acc -= DT;
      const s = L.race.snapshot();
      pushSnap(s);
      if (L.kind === "practice") { onState(s); for (const ev of L.race.events) feel(ev); }
    }
    if (L.kind === "attract" && L.race.phase === "finished") {
      if (L.restartAt === null) L.restartAt = now + 2500;
      else if (now > L.restartAt) startAttract();
    }
  }

  /* =================== reacting to race state =================== */
  function feel(ev) {
    if (ev.slot !== mySlot) return;
    if (ev.type === "wall") { buzz(25); beep(110, 0.08, "square", 0.05); }
    else if (ev.type === "bump") { buzz(15); beep(190, 0.06, "triangle", 0.06); }
    else if (ev.type === "finish") { buzz([80, 40, 120]); beep(660, 0.15, "triangle"); setTimeout(() => beep(990, 0.3, "triangle"), 160); }
  }

  let lastLobbyKey = "", lastCountdown = null;
  function onState(s) {
    const phase = s.phase;
    if (mode === "online") {
      if (phase === "lobby") { if (view !== "room") { showScreen("room"); $("results").hidden = true; } renderRoom(s); }
      else if (view !== "race") { showScreen("race"); $("results").hidden = true; }
    }
    if (phase === "countdown") {
      const n = Math.ceil(s.countdown);
      if (lastPhase !== "countdown") { tilt.zero = tilt.ok ? tilt.angle : null; closeMenu(); $("results").hidden = true; }
      if (n !== lastCountdown) { lastCountdown = n; beep(520, 0.12); }
    }
    if (phase === "racing" && lastPhase === "countdown") beep(1040, 0.35, "square", 0.09);
    if (phase === "finished" && lastPhase !== "finished") showResults(s);
    else if (phase === "finished") updateResultsNote(s);
    if (phase !== "countdown") lastCountdown = null;
    lastPhase = phase;
  }

  function renderRoom(s) {
    const host = s.host === mySlot;
    const key = JSON.stringify([s.players.map(p => p && [p.name, p.bot]), s.host, mySlot, s.laps, s.botLevel]);
    if (key === lastLobbyKey) return;
    lastLobbyKey = key;
    $("lanes").innerHTML = s.players.map((p, i) => {
      if (!p) return `<li class="empty"><span class="car" style="background:${G.COLORS[i]}33"></span><span class="nm">Lane ${i + 1}: empty</span>${host ? `<button class="add" data-add="1">+ Computer car</button>` : ""}</li>`;
      const tags = [i === mySlot ? "you" : "", i === s.host ? "host" : "", p.bot ? "computer" : ""].filter(Boolean)
        .map(t => `<span class="tag2">${t}</span>`).join("");
      return `<li><span class="car" style="background:${p.color}"></span><span class="nm">${esc(p.name)}</span>${tags}${host && p.bot ? `<button class="x" data-remove="${i}" aria-label="Remove ${esc(p.name)}">Remove</button>` : ""}</li>`;
    }).join("");
    $("hostBox").hidden = !host;
    $("guestNote").hidden = host;
    const h = s.players[s.host];
    $("guestNote").innerHTML = `Waiting for <b>${esc(h ? h.name : "the host")}</b> to start the race. Share the code so more friends can join.`;
    renderRoomLaps(); renderRoomLevel();
  }
  $("lanes").addEventListener("click", e => {
    const add = e.target.closest("[data-add]"), rem = e.target.closest("[data-remove]");
    if (add) send({ type: "addBot" });
    if (rem) send({ type: "removeBot", slot: Number(rem.dataset.remove) });
  });

  function showResults(s) {
    const order = s.players.map((p, i) => p && { ...p, i }).filter(Boolean).sort((a, b) => a.place - b.place);
    const me = s.players[mySlot];
    const winner = order[0];
    $("resTitle").textContent = me && me.place === 1 ? "You win!" : me ? `You finished ${ordinal(me.place)}` : `${winner.name} wins`;
    const best = winner.done;
    $("resList").innerHTML = order.map(p => {
      const time = p.done != null ? (p === winner ? fmt(p.done) : `+${(p.done - best).toFixed(1)} s`) : (s.laps > 1 ? `Lap ${p.lap}/${s.laps}` : "Not finished");
      return `<li class="${p.i === mySlot ? "me" : ""}"><span class="pos">${p.place}</span><span class="car" style="background:${p.color}"></span><span class="nm">${esc(p.name)}${p.bot ? " · computer" : ""}</span><b>${time}</b></li>`;
    }).join("");
    let buttons = "";
    if (mode === "practice") buttons = `<button class="btn go" data-act="again">Race again</button><button class="btn" data-act="home">Home</button>`;
    else if (s.host === mySlot) buttons = `<button class="btn go" data-act="again">Race again</button><button class="btn" data-act="room">Back to room</button>`;
    else buttons = `<button class="btn" data-act="home">Leave room</button>`;
    $("resBtns").innerHTML = buttons;
    updateResultsNote(s);
    $("results").hidden = false;
    $("menu").hidden = true;
  }
  function updateResultsNote(s) {
    if (mode !== "online" || s.host === mySlot) { $("resNote").textContent = ""; return; }
    const h = s.players[s.host];
    $("resNote").textContent = `Waiting for ${h ? h.name : "the host"} to start the next race…`;
  }
  $("resBtns").addEventListener("click", e => {
    const b = e.target.closest("[data-act]"); if (!b) return;
    const act = b.dataset.act;
    if (act === "home") goHome();
    else if (act === "room") send({ type: "lobby" });
    else if (act === "again") { if (mode === "practice") startPractice(); else send({ type: "start" }); }
  });

  /* =================== pause menu =================== */
  function openMenu() {
    $("menu").hidden = false;
    $("menuNote").textContent = mode === "online" ? "The race keeps going for everyone else." : "Practice is paused.";
    if (local && local.kind === "practice") local.paused = true;
  }
  function closeMenu() {
    $("menu").hidden = true;
    if (local && local.kind === "practice") { local.paused = false; local.last = performance.now(); }
  }
  $("menuBtn").onclick = openMenu;
  $("resume").onclick = closeMenu;
  $("quit").onclick = () => goHome();
  $("fullscreen").onclick = async () => {
    try {
      if (!document.fullscreenElement) { await document.documentElement.requestFullscreen(); try { await screen.orientation.lock("landscape"); } catch (e) {} }
      else await document.exitFullscreen();
    } catch (e) { toast("Full screen isn't available here. Installing the app gives you full screen."); }
    closeMenu();
  };

  /* =================== snapshots and smoothing =================== */
  function pushSnap(s) { snaps.push({ t: performance.now(), s }); if (snaps.length > 6) snaps.shift(); }
  function currentView(now) {
    if (!snaps.length) return null;
    const target = now - 1000 / G.TICK_RATE;
    let a = snaps[0], b = snaps[snaps.length - 1];
    for (let i = 0; i < snaps.length - 1; i++) {
      if (snaps[i].t <= target && snaps[i + 1].t >= target) { a = snaps[i]; b = snaps[i + 1]; break; }
    }
    const span = b.t - a.t, f = span > 0 ? clamp((target - a.t) / span, 0, 1) : 1;
    const players = b.s.players.map((p, i) => {
      const q = a.s.players[i];
      if (!p || !q || Math.hypot(p.x - q.x, p.y - q.y) > 120) return p;
      return { ...p, x: q.x + (p.x - q.x) * f, y: q.y + (p.y - q.y) * f, a: q.a + G.wrapAngle(p.a - q.a) * f };
    });
    return { ...b.s, players };
  }

  /* =================== drawing =================== */
  let cssW = 0, cssH = 0, dpr = 1, cache = null, cacheScale = 0, mini = null;
  const cam = { x: 1250, y: 825, z: 0.5, init: false };
  const SPAN = { near: 520, normal: 720, far: 980 };

  function resize() {
    cssW = innerWidth; cssH = innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, settings.quality === "high" ? 2 : 1.25);
    cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr);
    const want = settings.quality === "high" ? clamp(baseZoom() * dpr, 0.6, 1.6) : clamp(baseZoom() * dpr, 0.5, 0.8);
    if (!cache || Math.abs(want - cacheScale) > 0.15) { cacheScale = Math.round(want * 10) / 10; cache = buildCache(cacheScale); }
    mini = buildMini();
  }
  addEventListener("resize", resize);
  addEventListener("orientationchange", () => setTimeout(resize, 200));
  const baseZoom = () => Math.max(cssW, cssH) > 0 ? Math.min(cssW, cssH) / SPAN[settings.zoom] * (Math.min(cssW, cssH) < 500 ? 1 : 0.9) : 0.5;

  function offsetLine(c, off) {
    const n = track.pts.length;
    c.beginPath();
    for (let i = 0; i <= n; i++) {
      const p = track.pts[i % n], a = track.pts[(i - 1 + n) % n], b = track.pts[(i + 1) % n];
      const tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty) || 1;
      const x = p[0] - (ty / l) * off, y = p[1] + (tx / l) * off;
      i ? c.lineTo(x, y) : c.moveTo(x, y);
    }
  }

  function buildCache(k) {
    const W = G.WORLD.w, H = G.WORLD.h;
    const off = document.createElement("canvas");
    off.width = Math.round(W * k); off.height = Math.round(H * k);
    const c = off.getContext("2d");
    c.scale(k, k);
    c.fillStyle = "#17402a"; c.fillRect(0, 0, W, H);
    c.fillStyle = "#1a4a30";
    for (let y = 0; y < H; y += 120) c.fillRect(0, y, W, 60);
    // the name painted on the infield grass
    c.save(); c.font = "130px 'Russo One', Inter, sans-serif"; c.textAlign = "center"; c.fillStyle = "#ffffff16";
    c.fillText("ABHI RACING", 1330, 610); c.restore();
    // stacked shipping containers around the circuit
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const cols = ["#ff7a1a", "#2f7bff", "#1fa39a", "#e8c547", "#c4473a", "#7d8597", "#2ecc71"];
    for (let gy = 50; gy < H - 40; gy += 80) for (let gx = 50; gx < W - 60; gx += 96) {
      const x = gx + rnd() * 14, y = gy + rnd() * 12;
      const rot = rnd() < 0.3, w = rot ? 26 : 64, h = rot ? 64 : 26;
      if (rnd() < 0.42) continue;
      if (G.locate(track, x + w / 2, y + h / 2).dist < track.half + 70) continue;
      if (x > 900 && x < 1760 && y > 480 && y < 640) continue;           // keep the painted name clear
      const stack = rnd() < 0.35 ? 2 : 1;
      for (let s = 0; s < stack; s++) {
        const sx = x - s * 5, sy = y - s * 7;
        c.fillStyle = "#0008"; c.fillRect(sx + 5, sy + 6, w, h);
        c.fillStyle = cols[Math.floor(rnd() * cols.length)]; c.fillRect(sx, sy, w, h);
        c.strokeStyle = "#0003"; c.lineWidth = 1.5; c.beginPath();
        for (let i = 7; i < (rot ? h : w); i += 7) rot ? (c.moveTo(sx + 2, sy + i), c.lineTo(sx + w - 2, sy + i)) : (c.moveTo(sx + i, sy + 2), c.lineTo(sx + i, sy + h - 2));
        c.stroke();
        c.fillStyle = "#ffffff2a"; rot ? c.fillRect(sx, sy, w, 3) : c.fillRect(sx, sy, 3, h);
      }
    }
    // road: kerbs, asphalt, edge lines, lane lines
    const path = () => offsetLine(c, 0);
    c.lineJoin = "round";
    path(); c.lineWidth = track.half * 2 + 18; c.strokeStyle = "#f2f2f2"; c.stroke();
    c.setLineDash([20, 20]); c.strokeStyle = "#d8322b"; c.stroke(); c.setLineDash([]);
    path(); c.lineWidth = track.half * 2; c.strokeStyle = "#3a3f4b"; c.stroke();
    c.lineWidth = track.half * 2 - 8; c.strokeStyle = "#eef1f7"; c.stroke();
    c.lineWidth = track.half * 2 - 14; c.strokeStyle = "#3a3f4b"; c.stroke();
    c.setLineDash([28, 34]); c.lineWidth = 3; c.strokeStyle = "#ffffff55";
    for (let lane = 1; lane < G.LANES; lane++) { offsetLine(c, (lane - G.LANES / 2) * G.LANE_WIDTH); c.stroke(); }
    c.setLineDash([]);
    // start grid boxes and chequered line
    const grid = G.pointAt(track, track.length - 60);
    c.save(); c.translate(grid.x, grid.y); c.rotate(grid.angle);
    c.strokeStyle = "#ffffffaa"; c.lineWidth = 3;
    for (let l = 0; l < G.LANES; l++) {
      const o = (l - (G.LANES - 1) / 2) * G.LANE_WIDTH;
      c.beginPath(); c.moveTo(22, o - 16); c.lineTo(-24, o - 16); c.moveTo(22, o + 16); c.lineTo(-24, o + 16); c.moveTo(22, o - 16); c.lineTo(22, o + 16); c.stroke();
      c.fillStyle = "#ffffffcc"; c.font = "700 14px Inter, sans-serif"; c.textAlign = "center"; c.fillText(String(l + 1), -34, o + 5);
    }
    c.restore();
    const st = G.pointAt(track, 0);
    c.save(); c.translate(st.x, st.y); c.rotate(st.angle);
    const sq = 10, rows = Math.floor((track.half * 2 - 14) / sq);
    for (let r = 0; r < rows; r++) for (let col = 0; col < 3; col++) {
      c.fillStyle = (r + col) % 2 ? "#111" : "#fff";
      c.fillRect(col * sq - sq * 1.5, -track.half + 7 + r * sq, sq, sq);
    }
    c.restore();
    return off;
  }

  function buildMini() {
    const w = clamp(Math.round(Math.min(cssW, cssH) * 0.38), 110, 200), h = Math.round(w * G.WORLD.h / G.WORLD.w);
    const m = document.createElement("canvas");
    m.width = w * dpr; m.height = h * dpr;
    const c = m.getContext("2d");
    const k = (w / G.WORLD.w) * dpr;
    c.fillStyle = "#0b1020cc"; c.beginPath(); c.roundRect(0, 0, m.width, m.height, 12 * dpr); c.fill();
    c.setTransform(k, 0, 0, k, 0, 0);
    offsetLine(c, 0); c.lineJoin = "round"; c.lineWidth = track.half * 1.6; c.strokeStyle = "#5b6688"; c.stroke();
    const st = G.pointAt(track, 0);
    c.fillStyle = "#fff"; c.fillRect(st.x - 14, st.y - track.half, 28, track.half * 2);
    return { canvas: m, w, h, k: w / G.WORLD.w };
  }

  function drawCar(p, isMe, label) {
    ctx.save();
    ctx.translate(p.x, p.y); ctx.rotate(p.a);
    if (isMe) { ctx.fillStyle = "#ffffff26"; ctx.beginPath(); ctx.arc(0, 0, 30, 0, Math.PI * 2); ctx.fill(); }
    ctx.fillStyle = "#0007"; ctx.beginPath(); ctx.ellipse(4, 5, 21, 12, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#111";
    for (const [wx, wy] of [[-12, -11], [8, -11], [-12, 8], [8, 8]]) ctx.fillRect(wx, wy, 9, 3);
    ctx.fillStyle = p.color; ctx.beginPath(); ctx.roundRect(-19, -9, 38, 18, 6); ctx.fill();
    ctx.fillStyle = "#0b1020"; ctx.beginPath(); ctx.roundRect(-1, -7, 10, 14, 3); ctx.fill();
    ctx.fillStyle = "#ffffff66"; ctx.fillRect(-16, -2, 13, 4);
    ctx.fillStyle = "#0009"; ctx.fillRect(-21, -9, 3, 18);
    ctx.fillStyle = "#fff8"; ctx.fillRect(16, -7, 3, 4); ctx.fillRect(16, 3, 3, 4);
    ctx.restore();
    if (!label) return;
    ctx.font = "600 14px Inter, sans-serif";
    const tw = ctx.measureText(label).width + 12;
    ctx.fillStyle = isMe ? "#ff6a1aee" : "#0b1020cc";
    ctx.beginPath(); ctx.roundRect(p.x - tw / 2, p.y - 44, tw, 20, 6); ctx.fill();
    ctx.fillStyle = isMe ? "#1b0a00" : "#fff"; ctx.textAlign = "center"; ctx.fillText(label, p.x, p.y - 29);
  }

  function drawMinimap(s) {
    if (!mini || !settings.minimap) return;
    const x = cssW - mini.w - Math.max(10, safeRight()), y = 10 + safeTop();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.drawImage(mini.canvas, x, y, mini.w, mini.h);
    s.players.forEach((p, i) => {
      if (!p) return;
      const me = i === mySlot && mode !== "home";
      ctx.fillStyle = p.color; ctx.strokeStyle = "#fff"; ctx.lineWidth = me ? 2.5 : 1;
      ctx.beginPath(); ctx.arc(x + p.x * mini.k, y + p.y * mini.k, me ? 6 : 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    });
  }
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;top:0;right:0;width:0;height:0;padding-top:env(safe-area-inset-top);padding-right:env(safe-area-inset-right);visibility:hidden;pointer-events:none";
  document.body.appendChild(probe);
  const safeTop = () => parseFloat(getComputedStyle(probe).paddingTop) || 0;
  const safeRight = () => parseFloat(getComputedStyle(probe).paddingRight) || 0;

  /* =================== HUD =================== */
  const hud = { place: "", lap: "", time: "", speed: "", msg: "", msgClass: "" };
  const setText = (key, id, value, html) => { if (hud[key] !== value) { hud[key] = value; html ? ($(id).innerHTML = value) : ($(id).textContent = value); } };
  const distHistory = [];
  function updateHud(s, now) {
    const me = s.players[mySlot];
    if (!me) return;
    const cars = s.players.filter(Boolean).length;
    setText("place", "hPlace", `${me.place}<sup>${ordinal(me.place).slice(-2)}</sup><small>/${cars}</small>`, true);
    setText("lap", "hLap", `Lap ${me.lap}/${s.laps}`);
    setText("time", "hTime", fmt(me.done != null ? me.done : s.clock));
    const kmh = Math.round(Math.abs(me.v) / G.CAR.maxSpeed * 240);
    setText("speed", "hSpeed", settings.units === "mph" ? `${Math.round(kmh * 0.621)} <small>mph</small>` : `${kmh} <small>km/h</small>`, true);

    // wrong-way warning: losing distance while moving
    distHistory.push({ t: now, d: me.dist });
    while (distHistory.length && now - distHistory[0].t > 800) distHistory.shift();
    const lost = distHistory.length > 1 && distHistory[0].d - me.dist > 50 && Math.abs(me.v) > 40;

    let msg = "", cls = "";
    if (s.phase === "countdown") { msg = String(Math.max(1, Math.ceil(s.countdown))); cls = "big"; }
    else if (s.phase === "racing" && s.clock < 0.8) { msg = "GO!"; cls = "big go"; }
    else if (s.phase === "racing" && me.done != null) { msg = `Finished ${ordinal(me.place)}!`; cls = "info"; }
    else if (s.phase === "racing" && lost) { msg = "Wrong way!"; cls = "warn"; }
    else if (s.phase === "racing" && s.finishIn != null) { msg = `Race ends in ${s.finishIn} s`; cls = "info"; }
    else if (s.phase === "racing" && me.lap === s.laps && me.lap > 1 && me.dist % track.length < 400) { msg = "Final lap!"; cls = "info"; }
    if (hud.msg !== msg || hud.msgClass !== cls) { hud.msg = msg; hud.msgClass = cls; const el = $("cMsg"); el.textContent = msg; el.className = "cmsg " + cls; }
  }

  /* =================== main loop =================== */
  let lastFrame = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min((now - lastFrame) / 1000, 0.1); lastFrame = now;
    if (local) stepLocal(now);
    sendControls(now);

    const s = currentView(now);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#17402a"; ctx.fillRect(0, 0, cv.width, cv.height);
    if (!s) return;

    // Camera: follow my car (or the leader on the home screen), looking a little ahead.
    let target = s.players[mySlot];
    if (mode === "home" || !target) target = s.players.filter(Boolean).sort((a, b) => a.place - b.place)[0];
    let z = baseZoom();
    if (mode === "home") z *= 0.8;
    if (target) {
      const ahead = clamp(target.v, -100, 400) * 0.45;
      const tx = target.x + Math.cos(target.a) * ahead, ty = target.y + Math.sin(target.a) * ahead;
      const k = cam.init ? 1 - Math.exp(-dt * (mode === "home" ? 2 : 5)) : 1;
      cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k; cam.init = true;
      z *= 1 - clamp(Math.abs(target.v) / G.CAR.maxSpeed, 0, 1) * 0.12;      // ease out a little at speed
    }
    cam.z += (z - cam.z) * (1 - Math.exp(-dt * 3));

    const zz = cam.z * dpr;
    const left = cam.x - cssW / 2 / cam.z, top = cam.y - cssH / 2 / cam.z;
    if (cache) {
      const k = cacheScale;
      ctx.drawImage(cache, left * k, top * k, (cssW / cam.z) * k, (cssH / cam.z) * k, 0, 0, cv.width, cv.height);
    }
    ctx.setTransform(zz, 0, 0, zz, -left * zz, -top * zz);
    const order = s.players.map((p, i) => p && { p, i }).filter(Boolean);
    order.sort((a, b) => (a.i === mySlot) - (b.i === mySlot));             // draw my car last, on top
    for (const { p, i } of order) {
      const me = i === mySlot && mode !== "home";
      drawCar(p, me, settings.names || me ? (me ? (mode === "practice" ? "You" : p.name) : p.name) : "");
    }
    if (view === "race") drawMinimap(s);

    if (view === "race") {
      updateHud(s, now);
      const me = s.players[mySlot];
      engineSound(me ? me.v : 0, s.phase === "racing" && !(local && local.paused));
    } else engineSound(0, false);
  }

  /* =================== start =================== */
  applySettings();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { cache = null; resize(); });
  startAttract();
  showScreen("home");
  requestAnimationFrame(frame);
})();
