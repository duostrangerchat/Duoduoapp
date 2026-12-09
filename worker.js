// duostranger backend: one Durable Object pairs strangers and relays messages.
// Client -> server: "ping", {t:"find",ts,i} {t:"leave"} {t:"msg",m} {t:"typing"} {t:"report",r} {t:"block"}
// Server -> client: "pong", {t:"online",n} {t:"matched",c} {t:"msg",m} {t:"typing"} {t:"left"} {t:"verify"} {t:"banned"}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      if (req.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
      const origin = req.headers.get("Origin");
      if (origin && new URL(origin).host !== url.host) return new Response("Forbidden", { status: 403 });
      const stub = env.LOBBY.get(env.LOBBY.idFromName("main"));
      const r = new Request(req);
      r.headers.set("x-country", req.cf?.country || "XX");
      r.headers.set("x-ip", req.headers.get("CF-Connecting-IP") || "0");
      return stub.fetch(r);
    }
    return env.ASSETS.fetch(req);
  },
};

const DAY = 864e5;
const att = (ws) => ws.deserializeAttachment() || {};
const put = (ws, a) => ws.serializeAttachment(a);
const out = (ws, o) => { try { ws.send(typeof o === "string" ? o : JSON.stringify(o)); } catch {} };

async function hashIp(ip, salt) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ip));
  return [...new Uint8Array(buf)].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class Lobby {
  constructor(state, env) { this.state = state; this.env = env || {}; }

  live() { return this.state.getWebSockets().filter((w) => w.readyState === 1); }
  byId(id) { return this.live().find((w) => att(w).id === id); }
  broadcastOnline() { const n = this.live().length; for (const w of this.live()) out(w, { t: "online", n }); }

  async fetch(request) {
    const ip = await hashIp(request.headers.get("x-ip") || "0", this.env.IP_SALT || "ds");
    // bot protection: cap simultaneous connections per IP
    if (this.live().filter((w) => att(w).ip === ip).length >= 5) return new Response("Too many connections", { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    put(server, { id: crypto.randomUUID(), ip, c: request.headers.get("x-country") || "XX", p: null, w: false, v: false, prev: null, blk: [], i: [], last: 0, lf: 0, since: 0 });
    this.broadcastOnline();
    return new Response(null, { status: 101, webSocket: client });
  }

  unpair(ws) {
    const a = att(ws);
    if (a.p) {
      const partner = this.byId(a.p);
      if (partner) { put(partner, { ...att(partner), p: null }); out(partner, { t: "left" }); }
      a.prev = a.p;
    }
    a.p = null; a.w = false;
    put(ws, a);
  }

  async verify(token) {
    if (!this.env.TURNSTILE_SECRET) return true; // dev mode: no secret configured
    if (!token || typeof token !== "string") return false;
    try {
      const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
        method: "POST",
        body: new URLSearchParams({ secret: this.env.TURNSTILE_SECRET, response: token }),
      });
      return !!(await r.json()).success;
    } catch { return false; }
  }

  async strike(ip, reporterIp) {
    const s = this.state.storage, now = Date.now(), k = "rep:" + ip;
    let r = await s.get(k);
    if (!r || now - r.t > DAY) r = { t: now, by: [] };
    if (!r.by.includes(reporterIp)) r.by.push(reporterIp);
    if (r.by.length < 3) return s.put(k, r);
    // 3 different people reported within 24h -> ban (24h, then x3 each repeat, max 30 days)
    const nb = (await s.get("nb:" + ip)) || 0;
    await s.put("ban:" + ip, now + DAY * Math.min(30, 3 ** nb));
    await s.put("nb:" + ip, nb + 1);
    await s.delete(k);
    for (const w of this.live()) if (att(w).ip === ip) { out(w, { t: "banned" }); this.unpair(w); try { w.close(1000, "banned"); } catch {} }
  }

  async webSocketMessage(ws, data) {
    if (data === "ping") return out(ws, "pong");
    let m; try { m = JSON.parse(data); } catch { return; }

    if (m.t === "find") {
      let a = att(ws);
      const now = Date.now();
      if (now - a.lf < 800) return; // find flood limit
      put(ws, { ...a, lf: now });
      // --- async checks first; matching below is synchronous so it can't race ---
      if (!a.v) {
        if (!(await this.verify(m.ts))) return out(ws, { t: "verify" });
        put(ws, { ...att(ws), v: true });
      }
      const until = await this.state.storage.get("ban:" + a.ip);
      if (until && until > Date.now()) return out(ws, { t: "banned" });
      if (ws.readyState !== 1) return;

      this.unpair(ws);
      const me = att(ws);
      me.i = Array.isArray(m.i) ? m.i.filter((x) => typeof x === "string").slice(0, 9).map((x) => x.slice(0, 20)) : [];
      const pool = this.live().filter((w) => {
        if (w === ws) return false;
        const o = att(w);
        return o.w && o.id !== me.prev && o.prev !== me.id && !(me.blk || []).includes(o.ip) && !(o.blk || []).includes(me.ip);
      });
      const score = (w) => att(w).i.filter((x) => me.i.includes(x)).length;
      pool.sort((x, y) => score(y) - score(x) || att(x).since - att(y).since);
      const other = pool[0];
      if (other) {
        const o = att(other);
        put(other, { ...o, w: false, p: me.id });
        put(ws, { ...me, w: false, p: o.id });
        out(ws, { t: "matched", c: o.c });
        out(other, { t: "matched", c: me.c });
      } else {
        put(ws, { ...me, w: true, since: Date.now() });
      }
    } else if (m.t === "leave") {
      this.unpair(ws);
    } else if (m.t === "report" || m.t === "block") {
      const a = att(ws);
      const partner = a.p && this.byId(a.p);
      if (!partner) return;
      const pa = att(partner);
      put(ws, { ...a, blk: [...new Set([...(a.blk || []), pa.ip])].slice(-20) });
      this.unpair(ws);
      if (m.t === "report") await this.strike(pa.ip, a.ip);
    } else if (m.t === "msg" || m.t === "typing") {
      const a = att(ws);
      if (!a.p) return;
      const now = Date.now();
      if (now - a.last < 150) return; // message flood limit
      put(ws, { ...a, last: now });
      const partner = this.byId(a.p);
      if (!partner) return;
      if (m.t === "typing") out(partner, { t: "typing" });
      else {
        const text = String(m.m ?? "").trim().slice(0, 500);
        if (text) out(partner, { t: "msg", m: text });
      }
    }
  }

  webSocketClose(ws) { this.gone(ws); }
  webSocketError(ws) { this.gone(ws); }
  gone(ws) { try { this.unpair(ws); ws.close(); } catch {} this.broadcastOnline(); }
}
