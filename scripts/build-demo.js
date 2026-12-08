// Builds dist/abhi-racing-demo.html: the whole game in one file, offline practice mode only
// (no server, no install). Handy for trying the game anywhere.   Run: node scripts/build-demo.js
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = p => fs.readFileSync(path.join(root, p), "utf8");
const html = read("src/public/index.html");
const engine = read("src/shared/game.js");
const client = read("src/public/client.js");
if ((engine + client).includes("</script")) throw new Error("script text would break inlining");

const out = html
  .replace(/^\s*<link rel="(manifest|icon|apple-touch-icon)"[^>]*>\n/gm, "")      // app-install files need the server
  .replace('<script src="/shared/game.js"></script>', () => `<script>\n${engine}\n</script>`)
  .replace('<script src="/client.js"></script>', () => `<script>window.CC_DEMO = true;</script>\n<script>\n${client}\n</script>`);

fs.mkdirSync(path.join(root, "dist"), { recursive: true });
fs.writeFileSync(path.join(root, "dist", "abhi-racing-demo.html"), out);
console.log("Wrote dist/abhi-racing-demo.html", (out.length / 1024).toFixed(1) + " KB");
