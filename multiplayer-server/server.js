// server.js - 彩色方塊小隊 Node.js + WebSocket 後端 (部署至 Render)
// 安裝依賴: npm install ws
// 啟動指令: node server.js

import WebSocket, { WebSocketServer } from 'ws';
   const PORT = process.env.PORT || 8080;
   const wss = new WebSocketServer({ port: PORT });

const COLORS = ['#f43f5e', '#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#06b6d4'];
const PLAYER_SIZE = 34;
const GRAVITY = 1350;
const MOVE_SPEED = 240;
const JUMP_VEL = -540;
const GROUND_Y = 360;
const FALL_LIMIT_Y = 560;
const ROPE_MAX_DIST = 340;
const ROPE_PULL_FORCE = 420;

const rooms = new Map();

function generateLevel(maxPlayers) {
  const n = Math.max(2, Math.min(6, Number(maxPlayers) || 2));
  const gapWidth = 105 + (n - 2) * 32;
  const midLen = 280 + (n - 2) * 70;
  const platforms = [];
  let cursorX = 0;

  platforms.push({ x: cursorX, y: GROUND_Y, w: 320, h: 160, type: 'start' });
  cursorX += 320 + gapWidth;

  const midGaps = n >= 4 ? 2 : 1;
  for (let i = 0; i < midGaps; i++) {
    platforms.push({ x: cursorX, y: GROUND_Y - (i % 2 === 0 ? 18 : 0), w: midLen, h: 180, type: 'normal' });
    platforms.push({ x: cursorX + 90, y: GROUND_Y - 90, w: 96, h: 24, type: 'block' });
    cursorX += midLen + gapWidth + 15;
  }

  const goalX = cursorX + 120;
  platforms.push({ x: cursorX, y: GROUND_Y, w: 340, h: 160, type: 'goal' });

  return { platforms, goal: { x: goalX, y: GROUND_Y - 92, w: 72, h: 92 }, worldWidth: cursorX + 380, gapWidth };
}

function resetRoom(room) {
  room.level = generateLevel(room.maxPlayers);
  room.status = 'playing';
  room.statusTimer = 0;
  room.ropes = [];
  room.players.forEach((p, idx) => {
    p.x = 60 + idx * 54;
    p.y = GROUND_Y - PLAYER_SIZE - 4;
    p.vx = 0; p.vy = 0; p.onGround = false; p.atGoal = false;
  });
}

function broadcastRoom(room) {
  const payload = JSON.stringify({
    type: 'state',
    state: {
      roomCode: room.code,
      maxPlayers: room.maxPlayers,
      level: room.level,
      players: room.players,
      ropes: room.ropes,
      status: room.status
    }
  });
  for (const client of room.clients) {
    if (client.readyState === WebSocket.OPEN) client.send(payload);
  }
}

wss.on('connection', (ws) => {
  let currentRoom = null;
  let playerId = 'p_' + Math.random().toString(36).slice(2, 8);

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'join') {
      const code = (msg.roomCode || 'TEAM1').toUpperCase().slice(0, 8);
      if (!rooms.has(code)) {
        const maxPlayers = Math.max(2, Math.min(6, Number(msg.maxPlayers) || 4));
        rooms.set(code, {
          code, maxPlayers,
          level: generateLevel(maxPlayers),
          players: [], clients: new Set(), inputs: {},
          ropes: [], status: 'playing', statusTimer: 0
        });
      }
      const room = rooms.get(code);
      if (room.players.length >= room.maxPlayers) {
        ws.send(JSON.stringify({ type: 'error', message: '房間已滿' }));
        return;
      }
      currentRoom = room;
      room.clients.add(ws);
      room.players.push({
        id: playerId,
        name: String(msg.name || '方塊').slice(0, 10),
        color: COLORS[room.players.length % COLORS.length],
        x: 60 + room.players.length * 50,
        y: GROUND_Y - PLAYER_SIZE - 4,
        vx: 0, vy: 0, w: PLAYER_SIZE, h: PLAYER_SIZE,
        onGround: false, atGoal: false
      });
      room.inputs[playerId] = { left: false, right: false, jump: false, rope: false };
      ws.send(JSON.stringify({ type: 'joined', playerId }));
      broadcastRoom(room);
    }

    if (msg.type === 'input' && currentRoom) {
      currentRoom.inputs[playerId] = msg.input || {};
    }
    if (msg.type === 'restart' && currentRoom) {
      resetRoom(currentRoom);
    }
  });

  ws.on('close', () => {
    if (!currentRoom) return;
    currentRoom.clients.delete(ws);
    currentRoom.players = currentRoom.players.filter(p => p.id !== playerId);
    delete currentRoom.inputs[playerId];
    if (currentRoom.players.length === 0) rooms.delete(currentRoom.code);
  });
});

// 伺服器物理與判定迴圈 (30Hz)
const DT = 1 / 30;
setInterval(() => {
  for (const room of rooms.values()) {
    if (room.status !== 'playing') {
      room.statusTimer -= DT;
      if (room.statusTimer <= 0) resetRoom(room);
      broadcastRoom(room);
      continue;
    }

    for (const p of room.players) {
      const inp = room.inputs[p.id] || {};
      p.vx = (inp.right ? MOVE_SPEED : 0) - (inp.left ? MOVE_SPEED : 0);
      if (inp.jump && p.onGround) { p.vy = JUMP_VEL; p.onGround = false; }
      p.vy += GRAVITY * DT;
      p.x = Math.max(0, Math.min(room.level.worldWidth - p.w, p.x + p.vx * DT));
      p.y += p.vy * DT;
      p.onGround = false;

      for (const plat of room.level.platforms) {
        if (p.x + p.w > plat.x && p.x < plat.x + plat.w) {
          if (p.vy >= 0 && p.y + p.h >= plat.y && p.y + p.h - p.vy * DT <= plat.y + 18) {
            p.y = plat.y - p.h; p.vy = 0; p.onGround = true;
          }
        }
      }
    }

    // 互相堆疊碰撞
    for (let i = 0; i < room.players.length; i++) {
      for (let j = 0; j < room.players.length; j++) {
        if (i === j) continue;
        const a = room.players[i], b = room.players[j];
        if (a.x + a.w > b.x + 4 && a.x < b.x + b.w - 4) {
          if (a.vy >= 0 && a.y + a.h >= b.y && a.y + a.h - a.vy * DT <= b.y + 16) {
            a.y = b.y - a.h; a.vy = 0; a.onGround = true;
          }
        }
      }
    }

    // 繫繩拉人
    room.ropes = [];
    for (const p of room.players) {
      if (!(room.inputs[p.id] || {}).rope) continue;
      let target = null, minDist = ROPE_MAX_DIST;
      for (const o of room.players) {
        if (o.id === p.id || o.x >= p.x - 20) continue;
        const d = Math.hypot(p.x - o.x, p.y - o.y);
        if (d < minDist) { minDist = d; target = o; }
      }
      if (target) {
        const dx = p.x - target.x, dy = p.y - target.y;
        const len = Math.max(1, Math.hypot(dx, dy));
        target.x += (dx / len) * ROPE_PULL_FORCE * DT;
        target.y += (dy / len) * ROPE_PULL_FORCE * DT - 80 * DT;
        target.vy = Math.min(target.vy, 60);
        room.ropes.push({ fromX: p.x + p.w/2, fromY: p.y + p.h/2, toX: target.x + target.w/2, toY: target.y + target.h/2 });
      }
    }

    // 掉落失敗與通關判定 (至少 2 名玩家)
    if (room.players.some(p => p.y > FALL_LIMIT_Y)) {
      room.status = 'failed'; room.statusTimer = 2.0;
    } else {
      const g = room.level.goal;
      let goalCount = 0;
      for (const p of room.players) {
        p.atGoal = (p.x + p.w > g.x && p.x < g.x + g.w && p.y + p.h > g.y && p.y < g.y + g.h);
        if (p.atGoal) goalCount++;
      }
      if (room.players.length >= 2 && goalCount === room.players.length) {
        room.status = 'cleared'; room.statusTimer = 3.0;
      }
    }
    broadcastRoom(room);
  }
}, 1000 / 30);

console.log('彩色方塊小隊 WebSocket Server running on port ' + PORT);


