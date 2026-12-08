/*
 * A tiny WebSocket server (RFC 6455) using only Node's built-in modules.
 *
 * Why write our own? With zero dependencies there is no `npm install` step,
 * the container image stays small, and there are no third-party packages to patch.
 * It supports what this game needs: text messages, ping/pong, close.
 */
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_MESSAGE = 16 * 1024;     // a game message is ~100 bytes; refuse anything huge

class WsConnection extends EventEmitter {
  constructor(socket) {
    super();
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.open = true;
    this.alive = true;
    socket.setNoDelay(true);                       // send small game updates immediately
    socket.on("data", chunk => this.onData(chunk));
    socket.on("close", () => this.finish());
    socket.on("error", () => this.finish());
  }

  onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.open) {
      const frame = this.readFrame();
      if (!frame) return;
      this.handleFrame(frame);
    }
  }

  readFrame() {
    const b = this.buffer;
    if (b.length < 2) return null;
    const fin = (b[0] & 0x80) !== 0, opcode = b[0] & 0x0f, masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f, offset = 2;
    if (len === 126) { if (b.length < 4) return null; len = b.readUInt16BE(2); offset = 4; }
    else if (len === 127) {
      if (b.length < 10) return null;
      const big = b.readBigUInt64BE(2);
      if (big > BigInt(MAX_MESSAGE)) { this.close(1009, "message too big"); return null; }
      len = Number(big); offset = 10;
    }
    if (len > MAX_MESSAGE) { this.close(1009, "message too big"); return null; }
    if (!masked) { this.close(1002, "client frames must be masked"); return null; }
    if (b.length < offset + 4 + len) return null;
    const mask = b.subarray(offset, offset + 4);
    const payload = Buffer.from(b.subarray(offset + 4, offset + 4 + len));
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    this.buffer = b.subarray(offset + 4 + len);
    return { fin, opcode, payload };
  }

  handleFrame({ fin, opcode, payload }) {
    switch (opcode) {
      case 0x0: case 0x1: {                        // continuation / text
        this.fragments.push(payload);
        if (fin) {
          const text = Buffer.concat(this.fragments).toString("utf8");
          this.fragments = [];
          this.emit("message", text);
        }
        break;
      }
      case 0x8: this.close(1000, ""); break;       // client said goodbye
      case 0x9: this.writeFrame(0xA, payload); break; // ping -> pong
      case 0xA: this.alive = true; break;           // pong
      default: this.close(1003, "unsupported data");
    }
  }

  writeFrame(opcode, payload) {
    if (!this.open || this.socket.destroyed) return;
    const len = payload.length;
    let header;
    if (len < 126) header = Buffer.from([0x80 | opcode, len]);
    else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2); }
    else { header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
    this.socket.write(Buffer.concat([header, payload]));
  }

  send(text) { this.writeFrame(0x1, Buffer.from(text, "utf8")); }
  ping() { this.alive = false; this.writeFrame(0x9, Buffer.alloc(0)); }

  close(code = 1000, reason = "") {
    if (!this.open) return;
    const r = Buffer.from(reason, "utf8"), p = Buffer.alloc(2 + r.length);
    p.writeUInt16BE(code, 0); r.copy(p, 2);
    this.writeFrame(0x8, p);
    this.open = false;
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 1000).unref();
    this.finish();
  }

  terminate() { this.socket.destroy(); this.finish(); }

  finish() {
    if (this.closedEmitted) return;
    this.closedEmitted = true;
    this.open = false;
    this.emit("close");
  }
}

// Turn an HTTP "Upgrade: websocket" request into a WsConnection, or refuse it.
function acceptUpgrade(req, socket) {
  const key = req.headers["sec-websocket-key"];
  const ok = String(req.headers.upgrade || "").toLowerCase() === "websocket"
    && key && req.headers["sec-websocket-version"] === "13";
  if (!ok) {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return null;
  }
  const accept = crypto.createHash("sha1").update(key + GUID).digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
    "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  return new WsConnection(socket);
}

module.exports = { acceptUpgrade, WsConnection };
