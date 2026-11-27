const http = require("http");
const path = require("path");
const fs = require("fs");
const WebSocket = require("ws");

const PORT = Number(process.env.PORT || 8080);
const MAX_PLAYERS = 8;
const MATCH_SECONDS = 300;
const GOAL = 20;

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, `http://${req.headers.host}`).pathname;
  if (pathname === "/ping" || pathname === "/ping/") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*" });
    return res.end("mantaghe");
  }
  if (pathname === "/" || pathname === "/health") {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    return res.end("Mantaghe Atash server is running.");
  }
  res.writeHead(404); res.end("Not found");
});

const wss = new WebSocket.Server({ noServer: true, maxPayload: 16 * 1024 });
server.on("upgrade", (req, socket, head) => {
  if (new URL(req.url, `http://${req.headers.host}`).pathname !== "/ws") {
    socket.destroy(); return;
  }
  wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, req));
});

let nextId = 1;
const clients = new Map();
const room = {
  host: 0, mode: "team", map: "city", playing: false,
  left: MATCH_SECONDS, goal: GOAL, score: [0, 0], players: []
};
let matchTimer = null;

function send(ws, obj) {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}
function broadcast(obj, exceptId = null) {
  for (const p of room.players) {
    if (p.id !== exceptId) send(p.ws, obj);
  }
}
function publicPlayer(p) {
  return {
    id: p.id, name: p.name, look: p.look, team: p.team,
    k: p.k, d: p.d, x: p.x, y: p.y, z: p.z, a: p.a,
    b: p.b, c: p.c, g: p.g, v: p.v, w: p.w, h: p.h, dd: p.dd
  };
}
function roomState() {
  return {
    t: "room", host: room.host, mode: room.mode, map: room.map,
    playing: room.playing, left: Math.max(0, Math.ceil(room.left)),
    goal: room.goal, score: room.score,
    players: room.players.map(publicPlayer)
  };
}
function publishRoom() { broadcast(roomState()); }
function finishMatch() {
  if (!room.playing) return;
  room.playing = false;
  if (matchTimer) clearInterval(matchTimer);
  matchTimer = null;
  let winner = -1;
  if (room.mode === "team") {
    if (room.score[0] !== room.score[1]) winner = room.score[0] > room.score[1] ? 1 : 0;
  } else {
    const top = [...room.players].sort((a,b) => b.k-a.k)[0];
    if (top && top.k > 0) winner = top.id;
  }
  broadcast({ t: "end", winner, players: room.players.map(publicPlayer) });
  publishRoom();
}
function startMatch() {
  if (room.players.length < 2 || room.playing) return;
  room.playing = true; room.left = MATCH_SECONDS; room.score = [0, 0];
  for (const p of room.players) { p.k = 0; p.d = 0; p.dd = 0; }
  broadcast({ t: "start", room: roomState() });
  matchTimer = setInterval(() => {
    if (!room.playing) return;
    room.left -= 1;
    if (room.left <= 0) finishMatch();
    else publishRoom();
  }, 1000);
}
function removePlayer(p) {
  const i = room.players.indexOf(p);
  if (i < 0) return;
  room.players.splice(i, 1); clients.delete(p.id);
  if (room.host === p.id) room.host = room.players[0]?.id || 0;
  if (!room.players.length) {
    room.mode = "team"; room.map = "city"; room.playing = false;
    room.left = MATCH_SECONDS; room.score = [0, 0];
    if (matchTimer) clearInterval(matchTimer);
    matchTimer = null;
  }
  publishRoom();
}

wss.on("connection", ws => {
  const id = nextId++;
  const p = {
    id, ws, name: "بازیکن", look: {}, team: (room.players.length % 2) === 0 ? 1 : 0,
    k: 0, d: 0, x: 0, y: 0, z: 0, a: 0, b: 0, c: 0, g: 1, v: 0,
    w: "", h: 100, dd: 0, lastMsg: 0
  };
  ws._player = p;
  send(ws, { t: "welcome", id });
  ws.on("message", raw => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!m || typeof m.t !== "string") return;
    const now = Date.now();
    if (now - p.lastMsg < 8 && m.t !== "s") return;
    p.lastMsg = now;

    if (m.t === "hello") {
      if (room.players.length >= MAX_PLAYERS) { send(ws, { t: "full" }); return ws.close(); }
      p.name = String(m.name || "بازیکن").slice(0, 20);
      p.look = m.look && typeof m.look === "object" ? m.look : {};
      if (!room.host) room.host = p.id;
      p.team = room.players.filter(x => x.team === 1).length <= room.players.filter(x => x.team === 0).length ? 1 : 0;
      room.players.push(p); clients.set(p.id, p);
      publishRoom();
      return;
    }
    if (!room.players.includes(p)) return;

    if (m.t === "config" && p.id === room.host && !room.playing) {
      if (m.mode === "team" || m.mode === "ffa") room.mode = m.mode;
      if (m.map === "arena" || m.map === "city") room.map = m.map;
      if (room.mode === "team") room.players.forEach((x,i) => x.team = i % 2 ? 0 : 1);
      publishRoom(); return;
    }
    if (m.t === "start" && p.id === room.host) { startMatch(); return; }
    if (m.t === "s" && room.playing) {
      for (const k of ["x","y","z","a","b","v","h"]) if (Number.isFinite(Number(m[k]))) p[k] = Math.max(-1000, Math.min(1000, Number(m[k])));
      for (const k of ["c","g","dd"]) p[k] = m[k] ? 1 : 0;
      p.w = typeof m.w === "string" ? m.w.slice(0, 16) : "";
      broadcast({ ...m, id: p.id }, p.id);
      return;
    }
    if (m.t === "shot" && room.playing) {
      broadcast({ t:"shot", id:p.id, w:String(m.w||"").slice(0,16),
        a:Array.isArray(m.a)?m.a.slice(0,3).map(Number):[],
        b:Array.isArray(m.b)?m.b.slice(0,3).map(Number):[] }, p.id); return;
    }
    if (m.t === "hit" && room.playing) {
      const target = room.players.find(x => x.id === Number(m.to));
      if (target && target.id !== p.id) send(target.ws, { t:"hit", id:p.id, to:target.id,
        d:Math.max(0,Math.min(250,Number(m.d)||0)), head:!!m.head, w:String(m.w||"").slice(0,16) });
      return;
    }
    if (m.t === "dead" && room.playing) {
      const victim = p;
      if (!victim.dd) {
        victim.dd = 1; victim.d += 1;
        const killer = room.players.find(x => x.id === Number(m.by));
        if (killer && killer.id !== victim.id) {
          killer.k += 1;
          if (room.mode === "team") room.score[killer.team] += 1;
        }
        broadcast({ t:"dead", id:victim.id, by:killer ? killer.id : 0,
          head:!!m.head, w:String(m.w||"").slice(0,16) });
        if (room.mode === "team" && room.score.some(v => v >= room.goal)) finishMatch();
        else if (room.mode === "ffa" && killer && killer.k >= room.goal) finishMatch();
        else publishRoom();
      }
      return;
    }
    if (m.t === "wall" && room.playing) {
      broadcast({ t:"wall", id:p.id, x:Number(m.x)||0, y:Number(m.y)||0,
        z:Number(m.z)||0, hw:Number(m.hw)||1, hd:Number(m.hd)||1, wid:Number(m.wid)||0 }, p.id); return;
    }
    if (m.t === "whit" && room.playing) {
      broadcast({ t:"whit", id:p.id, wid:Number(m.wid)||0, d:Math.max(0,Number(m.d)||0) }, p.id);
    }
  });
  ws.on("close", () => removePlayer(p));
  ws.on("error", () => removePlayer(p));
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Mantaghe Atash server listening on ${PORT}`);
});
