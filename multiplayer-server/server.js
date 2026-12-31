// =========================================================================
// 彩色方塊小隊 - 多人合作 WebSocket 後端伺服器 (ES Module / Node.js)
// 適用於 Render 部署：npm start -> node server.js
// 環境變數：
//   PORT             (Render 自動提供，預設 8080)
//   ADMIN_PASS_HASH  (格式: salt:hash，使用 crypto.scryptSync 產生)
// =========================================================================
import http from 'http';
import crypto from 'crypto';
import { WebSocketServer } from 'ws';

const PORT = process.env.PORT || 8080;
const ADMIN_PASS_HASH = process.env.ADMIN_PASS_HASH || '';

// 遊戲物理與常數設定（與前端 index.html 保持一致）
const COLORS = ['#f43f5e', '#3b82f6', '#10b981', '#f59e0b', '#a855f7', '#06b6d4'];
const PLAYER_SIZE = 34;
const GRAVITY = 1350;
const MOVE_SPEED = 240;
const JUMP_VEL = -540;
const GROUND_Y = 360;
const FALL_LIMIT_Y = 560;
const ROPE_MAX_DIST = 340;
const ROPE_PULL_FORCE = 420;
const TICK_RATE = 60;

// 存放所有進行中的房間: Map<roomCode, Room>
const rooms = new Map();

// =========================================================================
// 1. 管理員密碼單向雜湊驗證 (scrypt + timingSafeEqual)
// =========================================================================
function verifyAdminPassword(inputPassword) {
  if (!ADMIN_PASS_HASH || typeof inputPassword !== 'string') return false;
  const parts = ADMIN_PASS_HASH.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  try {
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(inputPassword, salt, keyBuf.length);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch (err) {
    console.error('[管理員驗證錯誤]', err.message);
    return false;
  }
}

// =========================================================================
// 2. 瑪利歐風格長關卡與漸難系統產生器
// =========================================================================
function generateLevel(maxPlayers, stage = 1) {
  const n = Math.max(2, Math.min(6, Number(maxPlayers) || 2));
  const s = Math.max(1, Number(stage) || 1);
  const gapWidth = 105 + (n - 2) * 26 + (s - 1) * 16;
  const midLen = Math.max(180, 310 + (n - 2) * 40 - (s - 1) * 18);

  const platforms = [];
  const qblocks = [];
  const coins = [];
  const springs = [];
  const items = [];
  let cursorX = 0;

  // 起點平台
  platforms.push({ x: cursorX, y: GROUND_Y, w: 360, h: 160, type: 'start' });
  for (let c = 0; c < 3; c++) {
    coins.push({ id: `coin_start_${c}`, x: 180 + c * 38, y: GROUND_Y - 46, collected: false });
  }
  cursorX += 360 + gapWidth;

  // 中段平台（隨人數與關卡數增加數量與高低差）
  const midGaps = (n >= 4 ? 4 : 3) + Math.min(4, s - 1);
  for (let i = 0; i < midGaps; i++) {
    const yOffset = (i % 2 === 0 ? 20 : -12) + Math.min(26, (s - 1) * 7) * (i % 2 === 0 ? 1 : -0.5);
    const platY = GROUND_Y - yOffset;
    platforms.push({ x: cursorX, y: platY, w: midLen, h: 180, type: 'normal' });

    // 問號磚塊（頂撞出金幣 / 超級菇 / 無敵星）
    qblocks.push({
      id: `qb_${i}`,
      x: cursorX + Math.floor(midLen * 0.45),
      y: platY - 108,
      w: 36,
      h: 36,
      hit: false,
      reward: i % 3 === 1 ? 'star' : (i % 2 === 0 ? 'mushroom' : 'coin')
    });

    // 缺口上方金幣弧線
    for (let k = -1; k <= 1; k++) {
      coins.push({
        id: `coin_gap_${i}_${k}`,
        x: cursorX - gapWidth / 2 + k * 34,
        y: platY - 82 + Math.abs(k) * 18,
        collected: false
      });
    }

    // 彈簧墊
    if (i % 2 === 0) {
      springs.push({
        id: `sp_${i}`,
        x: cursorX + midLen - 54,
        y: platY - 18,
        w: 42,
        h: 18
      });
    }

    // 浮空磚塊
    platforms.push({
      x: cursorX + Math.floor(midLen * 0.2),
      y: platY - 96,
      w: 76,
      h: 22,
      type: 'block'
    });

    cursorX += midLen + gapWidth + (i % 2 === 1 ? 16 : 0);
  }

  // 終點平台
  const goalX = cursorX + 140;
  platforms.push({ x: cursorX, y: GROUND_Y, w: 380, h: 160, type: 'goal' });

  return {
    platforms,
    qblocks,
    coins,
    springs,
    items,
    goal: { x: goalX, y: GROUND_Y - 92, w: 72, h: 92 },
    worldWidth: cursorX + 420,
    gapWidth,
    stage: s
  };
}

// =========================================================================
// 3. 房間管理與狀態重置
// =========================================================================
function createRoom(roomCode, maxPlayers) {
  const safeMax = Math.max(2, Math.min(6, Number(maxPlayers) || 4));
  const room = {
    roomCode,
    maxPlayers: safeMax,
    stage: 1,
    score: 0,
    level: generateLevel(safeMax, 1),
    status: 'playing', // 'playing' | 'failed' | 'cleared'
    statusTimer: 0,
    ropes: [],
    players: [] // Array<{ id, ws, name, color, x, y, vx, vy, w, h, onGround, atGoal, boostTimer, starTimer, input }>
  };
  rooms.set(roomCode, room);
  return room;
}

function resetRoom(room, advanceStage = false) {
  if (!room) return;
  if (advanceStage) {
    room.stage = (room.stage || 1) + 1;
  }
  room.level = generateLevel(room.maxPlayers, room.stage);
  room.status = 'playing';
  room.statusTimer = 0;
  room.ropes = [];
  room.players.forEach((p, idx) => {
    p.x = 60 + idx * 54;
    p.y = GROUND_Y - PLAYER_SIZE - 4;
    p.vx = 0;
    p.vy = 0;
    p.onGround = false;
    p.atGoal = false;
    p.boostTimer = 0;
    p.starTimer = 0;
    p.input = { left: false, right: false, jump: false, rope: false };
  });
}

function serializeRoom(room) {
  return {
    roomCode: room.roomCode,
    maxPlayers: room.maxPlayers,
    stage: room.stage,
    score: room.score,
    level: room.level,
    status: room.status,
    ropes: room.ropes,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      x: Math.round(p.x * 10) / 10,
      y: Math.round(p.y * 10) / 10,
      w: p.w,
      h: p.h,
      atGoal: p.atGoal,
      boostTimer: Math.round((p.boostTimer || 0) * 10) / 10,
      starTimer: Math.round((p.starTimer || 0) * 10) / 10
    }))
  };
}

function broadcastRoom(room, payload) {
  const data = JSON.stringify(payload);
  for (const p of room.players) {
    if (p.ws && p.ws.readyState === 1) {
      try {
        p.ws.send(data);
      } catch (err) {
        console.error('[廣播錯誤]', err.message);
      }
    }
  }
}

function getAdminRoomList() {
  return Array.from(rooms.values()).map((r) => ({
    code: r.roomCode,
    players: r.players.length,
    maxPlayers: r.maxPlayers,
    stage: r.stage,
    score: r.score,
    status: r.status
  }));
}

// =========================================================================
// 4. 物理模擬主迴圈 (60 FPS)
// =========================================================================
function stepRoomPhysics(room, dt) {
  if (room.players.length === 0) return;

  if (room.status !== 'playing') {
    room.statusTimer -= dt;
    if (room.statusTimer <= 0) {
      resetRoom(room, room.status === 'cleared');
    }
    return;
  }

  for (const p of room.players) {
    p.boostTimer = Math.max(0, (p.boostTimer || 0) - dt);
    p.starTimer = Math.max(0, (p.starTimer || 0) - dt);

    const speedMult = p.starTimer > 0 ? 1.32 : (p.boostTimer > 0 ? 1.18 : 1.0);
    const jumpMult = p.boostTimer > 0 ? 1.14 : 1.0;
    const inp = p.input || { left: false, right: false, jump: false, rope: false };

    p.vx = ((inp.right ? MOVE_SPEED : 0) - (inp.left ? MOVE_SPEED : 0)) * speedMult;
    if (inp.jump && p.onGround) {
      p.vy = JUMP_VEL * jumpMult;
      p.onGround = false;
    }

    p.vy += GRAVITY * dt;
    p.x = Math.max(0, Math.min(room.level.worldWidth - p.w, p.x + p.vx * dt));
    p.y += p.vy * dt;
    p.onGround = false;

    // 平台碰撞
    for (const plat of room.level.platforms) {
      if (p.x + p.w > plat.x && p.x < plat.x + plat.w) {
        if (p.vy >= 0 && p.y + p.h >= plat.y && p.y + p.h - p.vy * dt <= plat.y + 18) {
          p.y = plat.y - p.h;
          p.vy = 0;
          p.onGround = true;
        }
      }
    }

    // 玩家互相堆疊（踩在隊友頭上）
    for (const other of room.players) {
      if (other.id === p.id) continue;
      if (p.x + p.w > other.x + 2 && p.x < other.x + other.w - 2) {
        if (p.vy >= 0 && p.y + p.h >= other.y && p.y + p.h - p.vy * dt <= other.y + 16) {
          p.y = other.y - p.h;
          p.vy = 0;
          p.onGround = true;
        }
      }
    }

    // 問號磚塊碰撞（由下方頂出金幣/道具）
    for (const qb of room.level.qblocks) {
      if (p.x + p.w > qb.x && p.x < qb.x + qb.w) {
        if (p.vy < 0 && p.y <= qb.y + qb.h && p.y - p.vy * dt >= qb.y + qb.h - 14) {
          p.y = qb.y + qb.h;
          p.vy = 60;
          if (!qb.hit) {
            qb.hit = true;
            if (qb.reward === 'coin') {
              room.score += 100;
            } else {
              room.level.items.push({
                id: `item_${qb.id}_${Date.now()}`,
                kind: qb.reward,
                x: qb.x + 6,
                y: qb.y - 30,
                vx: 75,
                vy: -160,
                w: 24,
                h: 24,
                collected: false
              });
            }
          }
        } else if (p.vy >= 0 && p.y + p.h >= qb.y && p.y + p.h - p.vy * dt <= qb.y + 14) {
          p.y = qb.y - p.h;
          p.vy = 0;
          p.onGround = true;
        }
      }
    }

    // 彈簧墊
    for (const sp of room.level.springs) {
      if (p.x + p.w > sp.x && p.x < sp.x + sp.w && p.y + p.h >= sp.y && p.y + p.h <= sp.y + sp.h + 14 && p.vy >= 0) {
        p.vy = JUMP_VEL * 1.48;
        p.onGround = false;
      }
    }

    // 金幣收集
    for (const c of room.level.coins) {
      if (!c.collected && Math.hypot((p.x + p.w / 2) - c.x, (p.y + p.h / 2) - c.y) < 30) {
        c.collected = true;
        room.score += 50;
      }
    }
  }

  // 更新已彈出的道具（超級菇 / 無敵星）
  for (const item of room.level.items) {
    if (item.collected) continue;
    item.vy += GRAVITY * 0.7 * dt;
    item.x += item.vx * dt;
    item.y += item.vy * dt;

    for (const plat of room.level.platforms) {
      if (item.x + item.w > plat.x && item.x < plat.x + plat.w && item.vy >= 0 && item.y + item.h >= plat.y && item.y + item.h - item.vy * dt <= plat.y + 18) {
        item.y = plat.y - item.h;
        item.vy = item.kind === 'star' ? -280 : 0;
      }
    }

    for (const p of room.players) {
      if (p.x + p.w > item.x && p.x < item.x + item.w && p.y + p.h > item.y && p.y < item.y + item.h) {
        item.collected = true;
        room.score += 200;
        if (item.kind === 'mushroom') p.boostTimer = 10;
        if (item.kind === 'star') p.starTimer = 8;
      }
    }
  }

  // 繫繩救援拉人
  room.ropes = [];
  for (const p of room.players) {
    if (!p.input || !p.input.rope) continue;
    let target = null;
    let minDist = ROPE_MAX_DIST;
    for (const other of room.players) {
      if (other.id === p.id || other.x >= p.x - 20) continue;
      const d = Math.hypot(p.x - other.x, p.y - other.y);
      if (d < minDist) {
        minDist = d;
        target = other;
      }
    }
    if (target) {
      const dx = p.x - target.x;
      const dy = p.y - target.y;
      const len = Math.max(1, Math.hypot(dx, dy));
      target.x += (dx / len) * ROPE_PULL_FORCE * dt;
      target.y += (dy / len) * ROPE_PULL_FORCE * dt;
      target.vy = Math.min(target.vy, -80);
      room.ropes.push({
        fromX: p.x + p.w / 2,
        fromY: p.y + p.h / 2,
        toX: target.x + target.w / 2,
        toY: target.y + target.h / 2
      });
    }
  }

  // 掉落深淵判定（無敵星可彈回）
  let anyFatalFall = false;
  for (const p of room.players) {
    if (p.y > FALL_LIMIT_Y) {
      if (p.starTimer > 0) {
        p.y = GROUND_Y - 120;
        p.vy = -480;
      } else {
        anyFatalFall = true;
      }
    }
  }

  if (anyFatalFall) {
    room.status = 'failed';
    room.statusTimer = 2.0;
    return;
  }

  // 過關判定（至少 2 人且全員抵達終點）
  const g = room.level.goal;
  let atGoalCount = 0;
  for (const p of room.players) {
    p.atGoal = p.x + p.w > g.x && p.x < g.x + g.w && p.y + p.h > g.y && p.y < g.y + g.h;
    if (p.atGoal) atGoalCount++;
  }
  if (room.players.length >= 2 && atGoalCount === room.players.length) {
    room.status = 'cleared';
    room.statusTimer = 3.0;
  }
}

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.05, (now - lastTick) / 1000);
  lastTick = now;
  for (const room of rooms.values()) {
    stepRoomPhysics(room, dt);
    if (room.players.length > 0) {
      broadcastRoom(room, { type: 'state', state: serializeRoom(room) });
    }
  }
}, 1000 / TICK_RATE);

// =========================================================================
// 5. HTTP 健康檢查 + WebSocket 伺服器建立
// =========================================================================
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('彩色方塊小隊 WebSocket 伺服器運作中！');
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('error', (err) => console.error('[WS 錯誤]', err.message));
  console.log('[新連線]', req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown');

  let currentRoom = null;
  let isAdmin = false;
  const playerId = 'p_' + Math.random().toString(36).slice(2, 8);

  const safeSend = (obj) => {
    if (ws.readyState === 1) {
      try {
        ws.send(JSON.stringify(obj));
      } catch (err) {
        console.error('[傳送失敗]', err.message);
      }
    }
  };

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    // --- 玩家加入房間 ---
    if (msg.type === 'join') {
      const code = String(msg.roomCode || 'TEAM1').replace(/\s+/g, '').toUpperCase().slice(0, 8) || 'TEAM1';
      const name = String(msg.name || '方塊').trim().slice(0, 10) || '方塊';
      const maxPlayers = Math.max(2, Math.min(6, Number(msg.maxPlayers) || 4));

      let room = rooms.get(code);
      if (!room) {
        room = createRoom(code, maxPlayers);
      }
      if (room.players.length >= room.maxPlayers) {
        safeSend({ type: 'error', message: `房間 ${code} 已滿 (${room.maxPlayers} 人)` });
        return;
      }

      const idx = room.players.length;
      const player = {
        id: playerId,
        ws,
        name,
        color: COLORS[idx % COLORS.length],
        x: 60 + idx * 54,
        y: GROUND_Y - PLAYER_SIZE - 4,
        vx: 0,
        vy: 0,
        w: PLAYER_SIZE,
        h: PLAYER_SIZE,
        onGround: false,
        atGoal: false,
        boostTimer: 0,
        starTimer: 0,
        input: { left: false, right: false, jump: false, rope: false }
      };
      room.players.push(player);
      currentRoom = room;

      safeSend({ type: 'joined', playerId, roomCode: code });
      safeSend({ type: 'state', state: serializeRoom(room) });
      return;
    }

    // --- 玩家操作輸入 ---
    if (msg.type === 'input' && currentRoom) {
      const p = currentRoom.players.find((pl) => pl.id === playerId);
      if (p && msg.input) {
        p.input = {
          left: Boolean(msg.input.left),
          right: Boolean(msg.input.right),
          jump: Boolean(msg.input.jump),
          rope: Boolean(msg.input.rope)
        };
      }
      return;
    }

    // --- 手動重新開始當前關卡 ---
    if (msg.type === 'restart' && currentRoom) {
      resetRoom(currentRoom, false);
      return;
    }

    // --- 管理員登入（單向雜湊驗證） ---
    if (msg.type === 'admin_login') {
      if (!ADMIN_PASS_HASH) {
        safeSend({ type: 'admin_auth', ok: false, message: '後端尚未設定 ADMIN_PASS_HASH 環境變數' });
        return;
      }
      if (verifyAdminPassword(msg.password)) {
        isAdmin = true;
        safeSend({ type: 'admin_auth', ok: true, message: '管理員驗證成功！' });
      } else {
        isAdmin = false;
        safeSend({ type: 'admin_auth', ok: false, message: '密碼錯誤，驗證失敗' });
      }
      return;
    }

    // --- 以下指令需管理員權限 ---
    if (msg.type === 'admin_list_rooms') {
      if (!isAdmin) return safeSend({ type: 'error', message: '未授權的管理操作' });
      safeSend({ type: 'admin_rooms', rooms: getAdminRoomList() });
      return;
    }

    if (msg.type === 'admin_reset_room') {
      if (!isAdmin) return safeSend({ type: 'error', message: '未授權的管理操作' });
      const target = rooms.get(String(msg.roomCode || '').toUpperCase());
      if (target) {
        resetRoom(target, false);
        safeSend({ type: 'admin_ok', message: `已重置房間 ${target.roomCode}` });
      } else {
        safeSend({ type: 'error', message: '找不到該房間' });
      }
      return;
    }

    if (msg.type === 'admin_delete_room') {
      if (!isAdmin) return safeSend({ type: 'error', message: '未授權的管理操作' });
      const code = String(msg.roomCode || '').toUpperCase();
      const target = rooms.get(code);
      if (target) {
        for (const p of target.players) {
          if (p.ws && p.ws.readyState === 1) {
            p.ws.send(JSON.stringify({ type: 'error', message: '房間已被管理員關閉' }));
            p.ws.close(1000, 'Room deleted by admin');
          }
        }
        rooms.delete(code);
        safeSend({ type: 'admin_ok', message: `已刪除房間 ${code}` });
      } else {
        safeSend({ type: 'error', message: '找不到該房間' });
      }
      return;
    }

    if (msg.type === 'admin_delete_all_rooms') {
      if (!isAdmin) return safeSend({ type: 'error', message: '未授權的管理操作' });
      for (const target of rooms.values()) {
        for (const p of target.players) {
          if (p.ws && p.ws.readyState === 1) {
            p.ws.send(JSON.stringify({ type: 'error', message: '伺服器房間已由管理員清空' }));
            p.ws.close(1000, 'All rooms deleted by admin');
          }
        }
      }
      rooms.clear();
      safeSend({ type: 'admin_ok', message: '已清空所有房間' });
      return;
    }
  });

  ws.on('close', () => {
    if (currentRoom) {
      currentRoom.players = currentRoom.players.filter((p) => p.id !== playerId);
      if (currentRoom.players.length === 0) {
        rooms.delete(currentRoom.roomCode);
      }
    }
  });
});

// 伺服器心跳保活 (避免 Render 代理切斷閒置連線)
setInterval(() => {
  for (const client of wss.clients) {
    if (client.isAlive === false) return client.terminate();
    client.isAlive = false;
    client.ping();
  }
}, 25000);

server.listen(PORT, () => {
  console.log(`彩色方塊小隊 WebSocket Server running on port ${PORT}`);
});
