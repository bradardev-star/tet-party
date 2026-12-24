import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomInt } from "node:crypto";
import { BET_MAX, BET_MIN, diceOutcome, parseBetAmount } from "./src/game.mjs";
import { applyGameAction, createGameState, publicGameState, ROOM_GAMES } from "./src/room-games.mjs";
import { hashSession, normalizeUsername, Store, validPassword } from "./src/store.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, "public");
const DATA_DIR = join(ROOT, "data");
const LEGACY_STATE_FILE = join(DATA_DIR, "state.json");
mkdirSync(DATA_DIR, { recursive: true });
const store = new Store(process.env.TP_DB_PATH || join(DATA_DIR, "tet-party.sqlite"));
const ROUND_OPEN_MS = 30_000;
const ROUND_BREAK_MS = 30_000;
const BOT_MIN_BALANCE = 800_000_000n;
const MAX_BODY_BYTES = 2_048;
const clients = new Set();
const roomClients = new Map();
const requestTimes = new Map();
let roundNumber;
let phase = "open";
let phaseEndsAt = Date.now() + ROUND_OPEN_MS;
let roundBets = [];
let history;
let previousResult;

const bots = [
  ["Linh Chi", "LC"], ["Minh Khang", "MK"], ["Bảo Ngọc", "BN"],
  ["Gia Huy", "GH"], ["Thảo My", "TM"], ["Đức Anh", "DA"],
  ["Khánh An", "KA"], ["Quỳnh Mai", "QM"], ["Tuấn Kiệt", "TK"],
];
if (existsSync(LEGACY_STATE_FILE)) {
  try {
    store.migrateLegacyState(JSON.parse(readFileSync(LEGACY_STATE_FILE, "utf8")));
  } catch (error) {
    console.error("Không chuyển được dữ liệu cũ sang SQLite:", error.message);
  }
}
store.cleanupSessions();
const refundedBets = store.refundOpenBets();
if (refundedBets) console.warn(`Đã hoàn điểm cho ${refundedBets} lượt chọn bị gián đoạn.`);
roundNumber = store.nextRoundNumber();
history = store.recentRounds();
previousResult = history[0] ?? null;

function makeId() {
  return randomBytes(18).toString("base64url");
}

function createBot(id, bot) {
  const existing = store.getPlayer(id);
  if (existing) return existing;
  const initial = {
    id,
    name: bot[0],
    short: bot[1],
    balance: BOT_MIN_BALANCE + BigInt(randomInt(0, 700_000_000)),
    isBot: true,
  };
  store.addPlayer(initial);
  return initial;
}

for (let i = 0; i < bots.length; i += 1) createBot(`bot-${i + 1}`, bots[i]);

function getSession(req, res) {
  const cookie = req.headers.cookie?.split(";").map((item) => item.trim()).find((item) => item.startsWith("tp_session="));
  let token = cookie?.slice("tp_session=".length);
  if (!token || !/^[\w-]{20,40}$/.test(token)) {
    token = makeId();
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader("Set-Cookie", `tp_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}`);
  }
  const tokenHash = hashSession(token);
  let player = store.getSessionPlayer(tokenHash);
  if (!player) {
    const legacyId = cookie ? token : null;
    const legacyPlayer = legacyId ? store.getPlayer(legacyId) : null;
    if (legacyPlayer && !legacyPlayer.isBot) {
      store.createSession(tokenHash, legacyId);
      player = legacyPlayer;
    } else {
      const id = makeId();
      player = store.createGuestSession(tokenHash, {
        id,
        name: `Khách-${id.slice(0, 4).toUpperCase()}`,
        short: "K",
        balance: 200_000n,
      });
    }
  }
  return { player, token, tokenHash };
}

function getTotals() {
  return roundBets.reduce((totals, bet) => {
    totals[bet.side] += bet.amount;
    return totals;
  }, { kien: 0n, phi: 0n });
}

function snapshot() {
  const totals = getTotals();
  const recentBets = roundBets.slice(-30).reverse().map((bet) => ({
    name: bet.player.name,
    short: bet.player.short,
    side: bet.side,
    amount: bet.amount.toString(),
    isBot: bet.player.isBot,
  }));
  return {
    round: roundNumber,
    phase,
    endsAt: phaseEndsAt,
    serverTime: Date.now(),
    online: clients.size,
    totals: { kien: totals.kien.toString(), phi: totals.phi.toString() },
    bets: recentBets,
    bots: bots.length,
    balance: null,
    previousResult,
    history: history.slice(0, 10),
  };
}

function roomSnapshot(room, playerId) {
  return {
    id: room.id,
    code: room.code,
    game: room.game,
    title: room.title,
    hostId: room.host_id,
    status: room.status,
    version: room.gameVersion,
    visibility: room.visibility,
    players: room.players,
    spectators: store.roomSpectators(room.id),
    chat: store.roomChat(room.id),
    limits: ROOM_GAMES[room.game],
    gameState: room.gameState ? publicGameState(room.gameState, playerId) : null,
  };
}

function send(res, status, data, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(data));
}

function broadcastRoom(roomId) {
  const room = store.roomById(roomId);
  if (!room) {
    const oldClients = roomClients.get(roomId);
    if (oldClients) {
      for (const client of oldClients) client.end();
      roomClients.delete(roomId);
    }
    return;
  }
  const subscriptions = roomClients.get(roomId);
  if (!subscriptions) return;
  for (const [res, playerId] of subscriptions) {
    if (!res.write(`event: room\ndata: ${JSON.stringify(roomSnapshot(room, playerId))}\n\n`)) {
      subscriptions.delete(res);
      res.end();
    }
  }
}

function broadcast() {
  const data = `event: state\ndata: ${JSON.stringify(snapshot())}\n\n`;
  for (const res of clients) {
    if (!res.write(data)) {
      clients.delete(res);
      res.end();
    }
  }
}

function phaseChange(next) {
  phase = next;
  phaseEndsAt = Date.now() + (next === "open" ? ROUND_OPEN_MS : ROUND_BREAK_MS);
  if (next === "break") finishRound();
  if (next === "open") {
    roundNumber += 1;
    roundBets = [];
    scheduleBots();
  }
  broadcast();
}

const roomTimers = new Map();

function setRoomTimer(roomId, delayMs) {
  roomTimers.set(roomId, Date.now() + delayMs);
}

function updatePlayingRoom(room, gameState, status = "playing") {
  if (store.updateRoomGame(room.id, "playing", room.gameVersion, gameState, status)) broadcastRoom(room.id);
}

function applyRoomBotTurns() {
  for (const room of store.listPlayingRooms()) {
    if (!room.gameState) continue;
    const state = room.gameState;
    const due = roomTimers.get(room.id);
    if (due && Date.now() < due) continue;
    try {
      if (state.game === "xidach" && state.phase === "playing") {
        for (const member of room.players) {
          if (member.isBot && !state.stood.includes(member.id)) applyGameAction(state, member.id, { type: "stand" });
        }
        updatePlayingRoom(room, state, state.phase === "finished" ? "finished" : "playing");
      } else if (state.game === "tienlen" && state.phase === "playing") {
        const member = room.players.find((entry) => entry.id === state.currentPlayer);
        if (member?.isBot) {
          const hand = state.hands[state.currentPlayer];
          if (hand.length) applyGameAction(state, state.currentPlayer, { type: "play", cards: [hand[0]] });
          else applyGameAction(state, state.currentPlayer, { type: "pass" });
          updatePlayingRoom(room, state, state.phase === "finished" ? "finished" : "playing");
        }
      } else if (state.game === "baucua") {
        if (state.phase === "betting") {
          const animals = ["bầu", "cua", "tôm", "cá", "gà", "nai"];
          for (const member of room.players) {
            if (!state.predictions[member.id]) applyGameAction(state, member.id, { type: "predict", animal: animals[randomInt(animals.length)] });
          }
          applyGameAction(state, state.players[0], { type: "roll" });
          updatePlayingRoom(room, state, "playing");
        } else if (state.phase === "revealed") {
          applyGameAction(state, state.players[0], { type: "next" });
          updatePlayingRoom(room, state, "playing");
        }
      } else if (state.game === "loto" && state.phase === "calling") {
        applyGameAction(state, state.players[0], { type: "call" });
        for (const member of room.players) {
          if (member.isBot) {
            try { applyGameAction(state, member.id, { type: "claim" }); } catch {}
          }
        }
        updatePlayingRoom(room, state, state.phase === "finished" ? "finished" : "playing");
      } else if (state.game === "masoi") {
        const alive = state.players.filter((id) => state.alive[id]);
        const moderator = alive[0];
        if (!moderator) continue;
        if (state.phase === "night") {
          for (const member of room.players) {
            if (!member.isBot || !state.alive[member.id]) continue;
            const role = state.roles[member.id];
            const target = alive.find((id) => id !== member.id && (role !== "wolf" || state.roles[id] !== "wolf"));
            if (!target) continue;
            try {
              if (role === "wolf") applyGameAction(state, member.id, { type: "kill", target });
              if (role === "seer") applyGameAction(state, member.id, { type: "inspect", target });
              if (role === "guard") applyGameAction(state, member.id, { type: "protect", target });
              if (role === "witch") applyGameAction(state, member.id, { type: "poison", target });
            } catch {}
          }
          applyGameAction(state, moderator, { type: "resolveNight" });
          updatePlayingRoom(room, state, state.phase === "finished" ? "finished" : "playing");
        } else if (state.phase === "day") {
          for (const member of room.players) {
            if (!member.isBot || !state.alive[member.id]) continue;
            const target = alive.find((id) => id !== member.id);
            if (target) {
              try { applyGameAction(state, member.id, { type: "vote", target }); } catch {}
            }
          }
          applyGameAction(state, moderator, { type: "resolveVote" });
          updatePlayingRoom(room, state, state.phase === "finished" ? "finished" : "playing");
        }
      }
    } catch {}
    setRoomTimer(room.id, 20_000);
  }
}

function finishRound() {
  const dice = [randomInt(1, 7), randomInt(1, 7), randomInt(1, 7)];
  const outcome = diceOutcome(dice);
  previousResult = { round: roundNumber, dice, total: dice.reduce((sum, die) => sum + die, 0), outcome };
  store.settleRound(previousResult);
  history.unshift(previousResult);
  history = history.slice(0, 12);
  setTimeout(broadcast, 2_200);
}

function scheduleBots() {
  for (const bot of store.listBots()) {
    setTimeout(() => {
      if (phase !== "open") return;
      const amount = BigInt(randomInt(1, 51)) * 100_000n;
      const side = randomInt(0, 2) === 0 ? "kien" : "phi";
      const current = store.getPlayer(bot.id);
      if (current.balance < BOT_MIN_BALANCE + amount) {
        const reserve = BOT_MIN_BALANCE + amount - current.balance;
        store.applyDelta(bot.id, reserve, "Bổ sung ngân quỹ BOT", roundNumber);
      }
      bot.balance = store.placeBet(bot.id, amount, side, roundNumber, randomBytes(16).toString("hex")).balance;
      roundBets.push({ player: bot, side, amount });
      broadcast();
    }, randomInt(2_000, ROUND_OPEN_MS - 2_000));
  }
}

function isRateLimited(id, limit = 10, windowMs = 10_000) {
  const now = Date.now();
  const recent = (requestTimes.get(id) ?? []).filter((time) => now - time < windowMs);
  if (recent.length >= limit) return true;
  recent.push(now);
  requestTimes.set(id, recent);
  return false;
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) {
      const error = new Error("Yêu cầu quá lớn.");
      error.statusCode = 413;
      throw error;
    }
  }
  return JSON.parse(raw || "{}");
}

function validateOrigin(req) {
  const origin = req.headers.origin;
  if (!origin || !req.headers.host) return false;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function staticFile(pathname, res) {
  const path = pathname === "/" ? "/index.html" : decodeURIComponent(pathname);
  const safe = normalize(path).replace(/^(\.\.(\/|\\|$))+/, "");
  const file = join(PUBLIC, safe);
  if (!file.startsWith(`${PUBLIC}/`) || !existsSync(file)) return false;
  const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
  res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
  createReadStream(file).pipe(res);
  return true;
}

const server = createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  let session;
  try {
    session = getSession(req, res);
    let { player } = session;
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/api/state") {
      const state = snapshot();
      state.balance = player.balance.toString();
      state.name = player.name;
      state.playerId = player.id;
      state.username = store.usernameForPlayer(player.id);
      state.isAuthenticated = Boolean(state.username);
      state.myBets = roundBets.filter((bet) => bet.player.id === player.id).map((bet) => ({ side: bet.side, amount: bet.amount.toString() }));
      return send(res, 200, state);
    }
    if (req.method === "GET" && url.pathname === "/api/transactions") {
      return send(res, 200, { transactions: store.transactionsFor(player.id) });
    }
    if (req.method === "GET" && url.pathname === "/api/rooms") {
      const game = url.searchParams.get("game");
      if (!game || !ROOM_GAMES[game]) return send(res, 400, { error: "Trò chơi phòng không hợp lệ." });
      return send(res, 200, { rooms: store.listRooms(game) });
    }
    if (req.method === "POST" && url.pathname === "/api/rooms") {
      if (!validateOrigin(req)) return send(res, 403, { error: "Nguồn gửi yêu cầu không hợp lệ." });
      if (isRateLimited(`rooms:${player.id}`, 5, 60_000)) return send(res, 429, { error: "Bạn tạo phòng quá nhanh." });
      const body = await readBody(req);
      const game = body.game;
      if (!ROOM_GAMES[game]) return send(res, 400, { error: "Trò chơi phòng không hợp lệ." });
      const title = typeof body.title === "string" ? body.title.trim().slice(0, 32) : "";
      const visibility = body.visibility === "private" ? "private" : "public";
      const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      const code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
      try {
        const room = store.createRoom({
          id: makeId(),
          code,
          game,
          title: title || `${ROOM_GAMES[game].label} của ${player.name}`,
          hostId: player.id,
          visibility,
        });
        broadcastRoom(room.id);
        return send(res, 201, { room: roomSnapshot(room, player.id), playerId: player.id });
      } catch (error) {
        if (String(error.message).includes("UNIQUE constraint failed: game_rooms.code")) return send(res, 503, { error: "Không tạo được mã phòng. Vui lòng thử lại." });
        throw error;
      }
    }
    const roomPath = url.pathname.match(/^\/api\/rooms\/([A-HJ-NP-Z2-9]{6})(?:\/(join|ready|leave|start|action|events|spectate|bot|chat))?$/i);
    if (roomPath) {
      const [, rawCode, operation] = roomPath;
      const room = store.roomByCode(rawCode);
      if (!room) return send(res, 404, { error: "Không tìm thấy phòng." });
      if (req.method === "GET" && !operation) {
        if (!store.roomForPlayer(room.id, player.id) && !store.roomSpectator(room.id, player.id)) return send(res, 403, { error: "Bạn cần tham gia phòng để xem trạng thái ván." });
        return send(res, 200, { room: roomSnapshot(room, player.id) });
      }
      if (req.method === "GET" && operation === "events") {
        if (!store.roomForPlayer(room.id, player.id) && !store.roomSpectator(room.id, player.id)) return send(res, 403, { error: "Bạn chưa tham gia phòng." });
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
        res.write(`event: room\ndata: ${JSON.stringify(roomSnapshot(room, player.id))}\n\n`);
        if (!roomClients.has(room.id)) roomClients.set(room.id, new Map());
        roomClients.get(room.id).set(res, player.id);
        const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 20_000);
        req.on("close", () => {
          clearInterval(heartbeat);
          const subscriptions = roomClients.get(room.id);
          subscriptions?.delete(res);
          if (!subscriptions?.size) roomClients.delete(room.id);
        });
        return;
      }
      if (req.method !== "POST" || !operation) return send(res, 405, { error: "Phương thức không hỗ trợ." });
      if (!validateOrigin(req)) return send(res, 403, { error: "Nguồn gửi yêu cầu không hợp lệ." });
      if (operation === "join") {
        if (room.status !== "waiting") {
          const spectatorRoom = store.addRoomSpectator(room.id, player.id);
          broadcastRoom(room.id);
          return send(res, 200, { room: roomSnapshot(spectatorRoom, player.id), playerId: player.id, spectator: true });
        }
        const result = store.joinRoom(room.id, player.id);
        if (result.error) return send(res, 409, { error: result.error });
        broadcastRoom(room.id);
        return send(res, 200, { room: roomSnapshot(result.room, player.id), playerId: player.id });
      }
      if (operation === "spectate") {
        const spectatorRoom = store.addRoomSpectator(room.id, player.id);
        broadcastRoom(room.id);
        return send(res, 200, { room: roomSnapshot(spectatorRoom, player.id), playerId: player.id, spectator: true });
      }
      if (operation === "bot") {
        if (room.host_id !== player.id) return send(res, 403, { error: "Chỉ Host mới được quản lý BOT." });
        const body = await readBody(req);
        if (typeof body.botId === "string") {
          const result = body.remove
            ? store.removeRoomBot(room.id, player.id, body.botId)
            : store.addRoomBot(room.id, body.botId);
          if (result.error) return send(res, 409, { error: result.error });
          broadcastRoom(room.id);
          return send(res, 200, { room: roomSnapshot(result.room, player.id), playerId: player.id });
        }
        const available = store.listBots();
        return send(res, 200, { bots: available.map((bot) => ({ id: bot.id, name: bot.name, short: bot.short, balance: bot.balance.toString(), isBot: bot.is_bot })) });
      }
      if (operation === "chat") {
        const body = await readBody(req);
        const result = store.addRoomChat(room.id, player.id, body.message);
        if (result.error) return send(res, 400, { error: result.error });
        broadcastRoom(room.id);
        return send(res, 200, { room: roomSnapshot(store.roomById(room.id), player.id), playerId: player.id });
      }
      if (!store.roomForPlayer(room.id, player.id)) return send(res, 403, { error: "Bạn chưa tham gia phòng." });
      if (operation === "ready") {
        const body = await readBody(req);
        const result = store.setRoomReady(room.id, player.id, body.ready !== false);
        if (result.error) return send(res, 409, { error: result.error });
        broadcastRoom(room.id);
        return send(res, 200, { room: roomSnapshot(result.room, player.id), playerId: player.id });
      }
      if (operation === "leave") {
        const result = store.leaveRoom(room.id, player.id);
        if (result.error) return send(res, 409, { error: result.error });
        broadcastRoom(room.id);
        return send(res, 200, { left: true });
      }
      if (operation === "start") {
        const gamePlayers = room.players.map((member) => member.id);
        let gameState;
        try {
          gameState = createGameState(room.game, gamePlayers);
        } catch (error) {
          return send(res, 409, { error: error.message });
        }
        const result = store.startRoom(room.id, player.id, gameState);
        if (result.error) return send(res, 409, { error: result.error });
        setRoomTimer(room.id, 20_000);
        broadcastRoom(room.id);
        return send(res, 200, { room: roomSnapshot(result.room, player.id), playerId: player.id });
      }
      if (operation === "action") {
        const body = await readBody(req);
        if (!room.gameState || room.status !== "playing") return send(res, 409, { error: "Ván chưa bắt đầu." });
        try {
          const nextState = applyGameAction(room.gameState, player.id, body);
          const nextStatus = nextState.phase === "finished" ? "finished" : "playing";
          if (!store.updateRoomGame(room.id, "playing", room.gameVersion, nextState, nextStatus)) return send(res, 409, { error: "Ván đã thay đổi. Tải lại trạng thái phòng." });
          broadcastRoom(room.id);
          const updatedRoom = store.roomById(room.id);
          return send(res, 200, { room: roomSnapshot(updatedRoom, player.id), playerId: player.id });
        } catch (error) {
          return send(res, 400, { error: error.message });
        }
      }
    }
    if (req.method === "GET" && url.pathname === "/api/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
      res.write(`event: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
      clients.add(res);
      broadcast();
      const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 20_000);
      req.on("close", () => { clearInterval(heartbeat); clients.delete(res); broadcast(); });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/bet") {
      if (!validateOrigin(req)) return send(res, 403, { error: "Nguồn gửi yêu cầu không hợp lệ." });
      if (isRateLimited(player.id)) return send(res, 429, { error: "Bạn thao tác quá nhanh. Thử lại sau ít giây nhé." });
      if (phase !== "open") return send(res, 409, { error: "Vòng chơi đã khóa. Chờ vòng tiếp theo nhé." });
      const body = await readBody(req);
      const amount = parseBetAmount(body.amount);
      const side = body.side;
      const requestId = body.requestId;
      if (!amount || amount < BET_MIN || amount > BET_MAX) return send(res, 400, { error: `Số điểm hợp lệ từ ${BET_MIN.toString()} đến ${BET_MAX.toString()} Đ.` });
      if (side !== "kien" && side !== "phi") return send(res, 400, { error: "Vui lòng chọn KIÊN hoặc PHI." });
      if (typeof requestId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        return send(res, 400, { error: "Mã yêu cầu không hợp lệ. Vui lòng thử lại." });
      }
      const bet = store.placeBet(player.id, amount, side, roundNumber, requestId);
      if (bet.conflict) return send(res, 409, { error: "Mã yêu cầu đã được dùng cho thao tác khác." });
      if (bet.stale) return send(res, 409, { error: "Yêu cầu này đã được xử lý ở vòng trước." });
      if (bet.insufficient) return send(res, 400, { error: "Số dư Đồng không đủ." });
      player = store.getPlayer(player.id);
      if (!bet.replayed) roundBets.push({ player, side, amount });
      const state = snapshot();
      state.balance = player.balance.toString();
      state.name = player.name;
      state.username = store.usernameForPlayer(player.id);
      state.isAuthenticated = Boolean(state.username);
      broadcast();
      return send(res, 200, state);
    }
    if (req.method === "POST" && url.pathname === "/api/auth/register") {
      if (!validateOrigin(req)) return send(res, 403, { error: "Nguồn gửi yêu cầu không hợp lệ." });
      if (isRateLimited(`auth:${req.socket.remoteAddress}`, 10, 60_000)) {
        return send(res, 429, { error: "Bạn thử quá nhiều lần. Vui lòng đợi một phút." });
      }
      const body = await readBody(req);
      const username = normalizeUsername(body.username);
      if (!username) return send(res, 400, { error: "Tên tài khoản cần 3–20 ký tự chữ, số, gạch dưới hoặc gạch nối." });
      if (!validPassword(body.password)) return send(res, 400, { error: "Mật khẩu cần từ 10 đến 128 ký tự." });
      if (store.usernameForPlayer(player.id)) return send(res, 409, { error: "Phiên này đã liên kết với một tài khoản." });
      if (!await store.register(player.id, username, body.password)) return send(res, 409, { error: "Tên tài khoản đã được sử dụng." });
      player = store.getPlayer(player.id);
      const state = snapshot();
      return send(res, 201, { ...state, balance: player.balance.toString(), name: player.name, playerId: player.id, username, isAuthenticated: true });
    }
    if (req.method === "POST" && url.pathname === "/api/auth/login") {
      if (!validateOrigin(req)) return send(res, 403, { error: "Nguồn gửi yêu cầu không hợp lệ." });
      if (isRateLimited(`auth:${req.socket.remoteAddress}`, 10, 60_000)) {
        return send(res, 429, { error: "Bạn thử quá nhiều lần. Vui lòng đợi một phút." });
      }
      const body = await readBody(req);
      const username = normalizeUsername(body.username);
      if (!username || typeof body.password !== "string" || body.password.length > 128) {
        return send(res, 400, { error: "Vui lòng nhập tên tài khoản và mật khẩu hợp lệ." });
      }
      const account = await store.authenticate(username, body.password);
      if (!account) return send(res, 401, { error: "Tên tài khoản hoặc mật khẩu không đúng." });
      const nextToken = makeId();
      const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
      res.setHeader("Set-Cookie", `tp_session=${nextToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}`);
      store.rotateSession(session.tokenHash, hashSession(nextToken), account.id);
      player = store.getPlayer(account.id);
      const state = snapshot();
      return send(res, 200, { ...state, balance: player.balance.toString(), name: player.name, playerId: player.id, username: account.name, isAuthenticated: true });
    }
    if (req.method === "POST" && url.pathname === "/api/auth/logout") {
      if (!validateOrigin(req)) return send(res, 403, { error: "Nguồn gửi yêu cầu không hợp lệ." });
      store.deleteSession(session.tokenHash);
      const token = makeId();
      const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
      res.setHeader("Set-Cookie", `tp_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}`);
      const id = makeId();
      player = store.createPlayerSession(hashSession(token), {
        id,
        name: `Khách-${id.slice(0, 4).toUpperCase()}`,
        short: "K",
        balance: 0n,
      }, false);
      const state = snapshot();
      return send(res, 200, { ...state, balance: player.balance.toString(), name: player.name, playerId: player.id, username: null, isAuthenticated: false });
    }
    if (req.method === "GET" && staticFile(url.pathname, res)) return;
    return send(res, 404, { error: "Không tìm thấy nội dung." });
  } catch (error) {
    console.error("Yêu cầu không thành công:", error.message);
    const status = error.statusCode ?? (error instanceof SyntaxError ? 400 : 500);
    return send(res, status, { error: status === 413 ? "Yêu cầu quá lớn." : error instanceof SyntaxError ? "Dữ liệu không hợp lệ." : "Máy chủ gặp sự cố. Vui lòng thử lại." });
  }
});

setInterval(() => {
  if (Date.now() >= phaseEndsAt) phaseChange(phase === "open" ? "break" : "open");
}, 250);
scheduleBots();
setInterval(applyRoomBotTurns, 1_000);

const port = Number(process.env.PORT) || 3000;
server.listen(port, "0.0.0.0", () => console.log(`TẾT PARTY đang chạy tại http://localhost:${port}`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const client of [...clients]) client.end();
    clients.clear();
    for (const subscriptions of roomClients.values()) for (const client of subscriptions.keys()) client.end();
    roomClients.clear();
    store.cleanupSessions();
    server.close(() => {
      store.close();
      process.exit(0);
    });
  });
}
