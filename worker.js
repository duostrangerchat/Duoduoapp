// duostranger backend. One Durable Object pairs strangers and relays messages.
// Sessions survive page refreshes and short disconnects (GRACE) so a chat can resume.
// Client -> server: "ping", {t:find,ts,i} {t:leave} {t:msg,m} {t:typing} {t:report,r} {t:block}
// Server -> client: "pong", {t:online,n} {t:matched,c} {t:msg,m} {t:typing} {t:left} {t:verify}
//                   {t:banned} {t:resume,c,h,e} {t:away} {t:back}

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

const DAY = 864e5, GRACE = 600e3, HIST = 60;
const BADW=new Set("fuck fucker fucking shit bitch cunt dick pussy porn nude nudes sex sexy horny naked boobs whore slut rape rapist nigger nigga faggot hitler ashawo oloshi escort hookup insta snap admin moderator support official duostranger".split(" "));
function badText(t){
 if(!t)return false;
 if(/https?:|www\.|@|[a-z0-9-]+\.(com|ng|net|org|io|me|co|app|xyz|link|ly|gg)\b/i.test(t))return true;
 if(/(\d[\s.\-()]*){7,}/.test(t))return true;
 const L=t.toLowerCase().replace(/[01!|345$]/g,c=>({"0":"o","1":"i","!":"i","|":"i","3":"e","4":"a","5":"s","$":"s"})[c]);
 if(/whatsapp|telegram|snapchat|instagram|tiktok|facebook|discord|cashapp|paypal|bitcoin|usdt|crypto|forex/.test(L.replace(/[^a-z]/g,"")))return true;
 return L.split(/[^a-z]+/).some(w=>BADW.has(w));
}
const clean = (t, max) => String(t || "").replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
const att = (ws) => ws.deserializeAttachment() || {};
const put = (ws, a) => ws.serializeAttachment(a);
const out = (ws, o) => { try { ws.send(typeof o === "string" ? o : JSON.stringify(o)); } catch {} };

async function hashIp(ip, salt) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(salt + ip));
  return [...new Uint8Array(buf)].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export class Lobby {
  constructor(state, env) {
    this.state = state; this.env = env || {};
    this.S = new Map();      // sid -> session (kept in memory, flushed to storage every ~2s)
    this.dirty = new Set();
    this.next = Infinity;    // time of the next scheduled alarm
    state.blockConcurrencyWhile(async () => {
      const all = await state.storage.list({ prefix: "s:" });
      for (const [k, v] of all) this.S.set(k.slice(2), v);
    });
  }

  // ---------- helpers ----------
  live() { return this.state.getWebSockets().filter((w) => w.readyState === 1); }
  sock(sid) { return this.live().find((w) => att(w).sid === sid); }
  broadcastOnline() { const n = this.live().length; for (const w of this.live()) out(w, { t: "online", n }); }
  mark(s) { this.dirty.add(s.sid); this.schedule(); }
  drop(sid) { this.S.delete(sid); this.dirty.delete(sid); this.state.storage.delete("s:" + sid); }
  schedule() {
    let t = Infinity;
    if (this.dirty.size) t = Date.now() + 2000;
    for (const s of this.S.values()) if (s.gone) t = Math.min(t, s.gone + GRACE + 500);
    if (t < this.next) { this.next = t; this.state.storage.setAlarm(t); }
  }

  async alarm() {
    this.next = Infinity;
    for (const sid of this.dirty) { const s = this.S.get(sid); if (s) this.state.storage.put("s:" + sid, s); }
    this.dirty.clear();
    const now = Date.now();
    for (const s of [...this.S.values()]) if (s.gone && now - s.gone > GRACE) { this.unpair(s); this.drop(s.sid); }
    this.schedule();
  }

  // ---------- connection ----------
  async fetch(request) {
    const url = new URL(request.url);
    let sid = url.searchParams.get("sid") || "";
    if (!/^[A-Za-z0-9]{16,40}$/.test(sid)) sid = crypto.randomUUID().replace(/-/g, "");
    const ip = await hashIp(request.headers.get("x-ip") || "0", this.env.IP_SALT || "ds");
    // bot protection: cap simultaneous connections per IP (a reconnect with the same sid replaces the old socket)
    if (this.live().filter((w) => att(w).ip === ip && att(w).sid !== sid).length >= 5) return new Response("Too many connections", { status: 429 });
    const olds = this.live().filter((w) => att(w).sid === sid);
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server);
    this.join(server, sid, ip, request.headers.get("x-country") || "XX");
    for (const o of olds) { try { o.close(1000, "replaced"); } catch {} }
    this.broadcastOnline();
    return new Response(null, { status: 101, webSocket: client });
  }

  join(ws, sid, ip, c) {
    let S = this.S.get(sid);
    if (!S) {
      S = { sid, ip, c, p: null, pc: "XX", prev: null, blk: [], i: [], v: false, w: false, since: 0, last: 0, lf: 0, hist: [], gone: 0, pl: false, vo: false, n: 0, lv: 0, nm: "", bio: "", pn: "", pb: "" };
      this.S.set(sid, S);
    }
    S.ip = ip; S.c = c; S.gone = 0;
    put(ws, { sid, ip });
    this.mark(S);
    // resume an active chat
    const P = S.p && this.S.get(S.p);
    if (S.p && P) {
      out(ws, { t: "resume", c: S.pc, nm: S.pn, bio: S.pb, h: S.hist });
      const ps = this.sock(P.sid); if (ps) out(ps, { t: "back" });
    } else if (S.p || S.pl) {
      // partner is gone for good
      const h = S.hist; S.p = null; S.pl = false; S.hist = [];
      out(ws, { t: "resume", c: S.pc, nm: S.pn, bio: S.pb, h, e: 1 });
    }
  }

  unpair(S) {
    if (S.p) {
      const P = this.S.get(S.p);
      if (P) {
        P.p = null; P.n = 0; P.prev = S.sid; P.pc = P.pc || "XX";
        const w = this.sock(P.sid);
        if (w) { P.hist = []; out(w, { t: "left" }); } else P.pl = true; // keep history to show on return
        this.mark(P);
      }
      S.prev = S.p;
    }
    S.p = null; S.w = false; S.hist = []; S.n = 0;
    this.mark(S);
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
    for (const o of [...this.S.values()]) {
      if (o.ip !== ip) continue;
      const w = this.sock(o.sid);
      if (w) out(w, { t: "banned" });
      this.unpair(o);
      if (w) try { w.close(1000, "banned"); } catch {}
    }
  }

  // ---------- messages ----------
  async webSocketMessage(ws, data) {
    if (data === "ping") return out(ws, "pong");
    let m; try { m = JSON.parse(data); } catch { return; }
    const S = this.S.get(att(ws).sid);
    if (!S) return;

    if (m.t === "find") {
      const now = Date.now();
      if (now - S.lf < 800) return; // find flood limit
      S.lf = now;
      // async checks first; matching below is synchronous so it can't race
      if (!S.v) {
        if (!(await this.verify(m.ts))) return out(ws, { t: "verify" });
        S.v = true;
      }
      const until = await this.state.storage.get("ban:" + S.ip);
      if (until && until > Date.now()) return out(ws, { t: "banned" });
      if (ws.readyState !== 1) return;

      this.unpair(S);
      S.i = Array.isArray(m.i) ? m.i.filter((x) => typeof x === "string").slice(0, 9).map((x) => x.slice(0, 20)) : [];
      const nm = clean(m.nm, 20), bio = clean(m.bio, 80);
      S.nm = badText(nm) ? "" : nm; S.bio = badText(bio) ? "" : bio;
      const pool = [...this.S.values()].filter((o) =>
        o !== S && o.w && !o.gone && this.sock(o.sid) &&
        o.sid !== S.prev && o.prev !== S.sid && !S.blk.includes(o.ip) && !o.blk.includes(S.ip));
      const score = (o) => o.i.filter((x) => S.i.includes(x)).length;
      pool.sort((x, y) => score(y) - score(x) || x.since - y.since);
      const O = pool[0];
      if (O) {
        O.w = false; O.p = S.sid; O.pc = S.c; O.hist = []; O.n = 0; O.pn = S.nm; O.pb = S.bio;
        S.w = false; S.p = O.sid; S.pc = O.c; S.hist = []; S.n = 0; S.pn = O.nm; S.pb = O.bio;
        this.mark(O);
        out(ws, { t: "matched", c: O.c, nm: O.nm, bio: O.bio });
        const ow = this.sock(O.sid); if (ow) out(ow, { t: "matched", c: S.c, nm: S.nm, bio: S.bio });
      } else {
        S.w = true; S.since = Date.now();
      }
      this.mark(S);
    } else if (m.t === "leave") {
      this.unpair(S);
    } else if (m.t === "report" || m.t === "block") {
      const P = S.p && this.S.get(S.p);
      if (!P) return;
      const pip = P.ip;
      S.blk = [...new Set([...S.blk, pip])].slice(-20);
      this.unpair(S);
      if (m.t === "report") await this.strike(pip, S.ip);
    } else if (m.t === "vo") {
      S.vo = !!m.v; this.mark(S);
    } else if (m.t === "voice") {
      // Voice notes: both people must opt in, and both must have sent 3+ text messages. Relayed only, never stored.
      const P = S.p && this.S.get(S.p);
      if (!P) return;
      if (!S.vo) return out(ws, { t: "vno", r: "self" });
      if (!P.vo) return out(ws, { t: "vno", r: "them" });
      if ((S.n || 0) < 3 || (P.n || 0) < 3) return out(ws, { t: "vno", r: "wait" });
      const now = Date.now();
      if (now - (S.lv || 0) < 3000) return out(ws, { t: "vno", r: "fast" });
      const mt = String(m.mt || "").split(";")[0];
      if (typeof m.d !== "string" || m.d.length > 260000 || !/^[A-Za-z0-9+/=]+$/.test(m.d) || !/^audio\/(webm|mp4|ogg|aac|mpeg)$/.test(mt)) return;
      S.lv = now;
      const secs = Math.max(0, Math.min(31, Math.round(Number(m.s) || 0)));
      const label = "🎤 Voice note";
      S.hist.push({ f: "me", m: label }); if (S.hist.length > HIST) S.hist.shift();
      P.hist.push({ f: "th", m: label }); if (P.hist.length > HIST) P.hist.shift();
      this.mark(S); this.mark(P);
      const pw = this.sock(P.sid);
      if (!pw) return out(ws, { t: "vno", r: "them" });
      out(pw, { t: "voice", d: m.d, mt, s: secs });
      out(ws, { t: "vok" });
    } else if (m.t === "msg" || m.t === "typing") {
      const P = S.p && this.S.get(S.p);
      if (!P) return;
      const now = Date.now();
      if (now - S.last < 150) return; // message flood limit
      S.last = now;
      const pw = this.sock(P.sid);
      if (m.t === "typing") { if (pw) out(pw, { t: "typing" }); return; }
      const text = String(m.m ?? "").trim().slice(0, 500);
      if (!text) return;
      S.n = (S.n || 0) + 1;
      S.hist.push({ f: "me", m: text }); if (S.hist.length > HIST) S.hist.shift();
      P.hist.push({ f: "th", m: text }); if (P.hist.length > HIST) P.hist.shift();
      this.mark(S); this.mark(P);
      if (pw) out(pw, { t: "msg", m: text });
    }
  }

  webSocketClose(ws) { this.gone(ws); }
  webSocketError(ws) { this.gone(ws); }
  gone(ws) {
    const sid = att(ws).sid;
    try { ws.close(); } catch {}
    const S = this.S.get(sid);
    if (S && !this.sock(sid)) { // no newer socket took over
      S.w = false; S.gone = Date.now();
      const P = S.p && this.S.get(S.p);
      const pw = P && this.sock(P.sid);
      if (pw) out(pw, { t: "away" });
      this.mark(S);
    }
    this.broadcastOnline();
  }
}
