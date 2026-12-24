import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomInt } from "node:crypto";
import { BET_MAX, BET_MIN, diceOutcome, parseBetAmount } from "./src/game.mjs";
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

function send(res, status, data, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(data));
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
      state.username = store.usernameForPlayer(player.id);
      state.isAuthenticated = Boolean(state.username);
      state.myBets = roundBets.filter((bet) => bet.player.id === player.id).map((bet) => ({ side: bet.side, amount: bet.amount.toString() }));
      return send(res, 200, state);
    }
    if (req.method === "GET" && url.pathname === "/api/transactions") {
      return send(res, 200, { transactions: store.transactionsFor(player.id) });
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
      return send(res, 201, { ...state, balance: player.balance.toString(), name: player.name, username, isAuthenticated: true });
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
      return send(res, 200, { ...state, balance: player.balance.toString(), name: player.name, username: account.name, isAuthenticated: true });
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
      return send(res, 200, { ...state, balance: player.balance.toString(), name: player.name, username: null, isAuthenticated: false });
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

const port = Number(process.env.PORT) || 3000;
server.listen(port, "0.0.0.0", () => console.log(`TẾT PARTY đang chạy tại http://localhost:${port}`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const client of [...clients]) client.end();
    clients.clear();
    store.cleanupSessions();
    server.close(() => {
      store.close();
      process.exit(0);
    });
  });
}
