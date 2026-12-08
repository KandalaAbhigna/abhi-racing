# Abhi Racing

A real-time racing game for phones. Up to **5 players** race on a **5-lane** track, with computer
cars to fill empty lanes. Each phone installs it like an app (icon on the home screen, full screen,
practice works offline). One container runs the whole thing.

![Abhi Racing on a phone in landscape](docs/race.png)

## Play

| | How |
| --- | --- |
| **Race friends** | One person taps **Create a room** and becomes the host. Tap **Invite friends** to send the link (WhatsApp, Messages…), or read out the 4-letter code. Friends tap **Join**. The host can add computer cars, choose 1–5 laps and difficulty, then taps **Start race**. |
| **Practice** | On the home screen choose 0–4 computer cars, laps and difficulty, then tap **Practice**. Works with no internet. |
| **Phone controls** | ◀ ▶ to steer, BRAKE and GAS on the other side. Or switch to **Tilt phone** in Settings. |
| **Keyboard** | Arrow keys or W A S D. Space brakes. Esc opens the pause menu. |

Hitting a wall head-on costs a lot of speed, scraping along it costs some. Bumping is allowed.
When the first car finishes, everyone else has 20 seconds to cross the line.

### Settings (gear icon)

| Setting | What it does |
| --- | --- |
| Steering: Buttons / Tilt phone | Tilt uses the phone's motion sensor. Tap **Calibrate** while holding the phone how you like to drive. If left and right feel reversed, turn on **Reverse tilt direction**. |
| Auto-gas | The car accelerates by itself; you only steer and brake. Easiest on a phone. |
| Pedals on the left | For left-handed players. |
| Button size | Normal or Large. |
| Sound, Vibration | Engine sound, beeps; buzz on wall hits and bumps (Android only, iPhones do not allow web vibration). |
| Camera | Near, Normal or Far. |
| Minimap, Name tags | Show or hide. |
| Graphics | **Battery saver** draws at lower resolution for older phones. |
| Speed | km/h or mph. |

## Install it on a phone

The game is an installable web app (a "Progressive Web App"). Friends open your game's address and:

* **Android (Chrome):** tap **Install app on this phone** on the home screen, or menu ⋮ → **Install app**.
* **iPhone (Safari):** tap **Share** → **Add to Home Screen**.

Installing needs a secure **https://** address. Playing in the browser works on plain http too.

## Run it

You need **Node.js 22+** or **Docker**. There are no npm packages to install.

```bash
npm test          # 25 tests: race rules, computer drivers, a real server with 5 connected players
npm start         # http://localhost:8080

docker build -t abhi-racing . && docker run -p 8080:8080 abhi-racing
docker compose up --build                                     # same thing, settings written down
kubectl apply -f k8s/game.yaml && kubectl port-forward service/abhi-racing 8080:80
```

### Getting it to your friends' phones

| Where your friends are | What to do |
| --- | --- |
| Same Wi-Fi | Run it on your laptop. Friends open `http://<your-laptop-IP>:8080`. (Playing works; installing needs https.) |
| Anywhere, for one evening | Run it, then `cloudflared tunnel --url http://localhost:8080`. Send friends the `https://….trycloudflare.com` link it prints. Free, no account; the link changes each time and stops when you close it. |
| Anywhere, always on | Deploy the container (the pipeline already publishes it to GitHub Container Registry) to a cloud host such as Amazon ECS, Google Cloud Run, Render or Fly.io. You get a permanent https link. |

### Turning it into an Android APK (optional)

Once the game has a permanent https address, go to **pwabuilder.com**, paste the address, and
download the Android package. It wraps this same app, so there is nothing extra to maintain.
An iPhone App Store build needs a Mac and an Apple developer account.

## How it works

```
 Phone 1 ─┐  controls (30/s)   ┌──────────────────────────────┐   car positions (30/s)  ┌─ Phone 1
 Phone 2 ─┼─────────────────▶  │ Server (Node.js, container)  │ ──────────────────────▶ ├─ Phone 2
 …up to 5 ┘    WebSocket       │  room "KQPX": Race engine    │       WebSocket         └─ …up to 5
                               │  + computer drivers          │
                               └──────────────────────────────┘
```

* **The server is the referee.** Phones only send which controls are pressed. The server runs the
  physics and the computer drivers, so nobody can cheat.
* **One engine, two places.** `src/shared/game.js` runs on the server for online races and on the
  phone for offline practice. Same rules everywhere.
* **Smooth on any phone.** 30 updates a second, blended on screen for 60/120 Hz displays. The
  camera follows your car and eases out a little at speed; the minimap shows everyone.
* **No dependencies.** The WebSocket protocol is written with Node's built-in modules
  (`src/ws.js`): no `npm install`, a tiny image, nothing third-party to patch.

```
src/
  shared/game.js      race engine: 5-lane track, physics, walls, bumps, laps, computer drivers, results
  server.js           HTTP + WebSocket server, rooms with a host, 30 Hz loop, health checks, clean shutdown
  ws.js               minimal WebSocket server
  public/index.html   app screens and styles
  public/client.js    app logic: screens, controls (buttons/tilt/auto-gas), camera, minimap, sound, settings
  public/sw.js        offline worker (keeps the app on the phone)
  public/manifest.webmanifest, public/icons/   what makes it installable
test/                 node:test unit + integration tests
k8s/game.yaml         Deployment + Service with probes, limits, security settings
.github/workflows/ci-cd.yml   the pipeline
scripts/build-demo.js builds dist/abhi-racing-demo.html: offline practice in one file, no server
```

## The CI/CD pipeline

```
 push / pull request
        │
        ▼
 1. Test ──────────▶ 2. Build image + smoke test ──────────▶ 3. Publish to GHCR
    npm test            docker build                            only on main
    (25 tests)          docker run, wait for /healthz           :latest and :sha-<commit>
```

* **Pull request:** stages 1 and 2. Proves the change works; publishes nothing.
* **Push to main:** all three. Image: `ghcr.io/<your-github-username>/<repo>:latest`.
* **No secrets to set up.** Uses GitHub's built-in `GITHUB_TOKEN`.
* This is **continuous delivery**: every image on main is tested and ready, and you decide when to
  deploy it. An automatic deploy step after stage 3 would make it **continuous deployment**.
* The build's commit goes into `APP_VERSION`. It shows on `/healthz`, and it names the phones'
  offline cache, so phones pick up each new release automatically.

New GHCR packages are private by default. To let a cluster pull without credentials, open the
package on GitHub and set its visibility to public (or add an image pull secret).

## Where the course topics show up

| Course topic | In this project |
| --- | --- |
| Containers vs VMs (Wk 1, 4) | One small image (Node base + the game's files) instead of a VM |
| Stateless vs stateful (Wk 1, 4) | Rooms live in memory, so the server is stateful; that is why Kubernetes runs 1 replica |
| Images, registries (Wk 1, 4, 5) | `Dockerfile` builds the image; the pipeline pushes it to GHCR |
| Docker run/stop (Wk 5) | `docker stop` sends SIGTERM; the server tells players and shuts down cleanly |
| Health and logging (Wk 1, 4, 5) | `HEALTHCHECK`, `/healthz`, `/readyz`, one JSON log line per event |
| Orchestration, desired state (Wk 6, 7) | `replicas: 1`, liveness/readiness probes, rolling update in `k8s/game.yaml` |
| Security at scale (Wk 6, 7) | non-root user, read-only filesystem, dropped capabilities, message size and rate limits, host-only commands |
| CI/CD (Wk 6, 7) | `.github/workflows/ci-cd.yml`: test, build, smoke test, publish |
| Amazon ECS (Wk 9) | The same image runs as an ECS task: container port 8080, health check `/healthz` |

## Scaling past one server (next step, not built)

Players in the same room must reach the same server copy. Two common fixes: sticky sessions on the
load balancer keyed by room code, or keeping rooms in a shared store such as Redis with one copy
owning each room. For sizing: a full 5-car room sends each player about 770 bytes, 30 times a
second (about 23 KB/s per player).

## Settings for the server

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Port to listen on |
| `APP_VERSION` | `dev` | Shown on `/healthz`; names the phones' offline cache. The pipeline sets it to the git commit |
| `MAX_ROOMS` | `200` | Refuse new rooms beyond this |
| `QUIET` | unset | `1` turns off logs (used by tests) |
