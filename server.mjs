import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomInt } from "node:crypto";
import { BET_MAX, BET_MIN, diceOutcome, parseBetAmount, settleBet } from "./src/game.mjs";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, "public");
const DATA_DIR = join(ROOT, "data");
const STATE_FILE = join(DATA_DIR, "state.json");
const ROUND_OPEN_MS = 30_000;
const ROUND_BREAK_MS = 30_000;
const BOT_MIN_BALANCE = 800_000_000n;
const MAX_BODY_BYTES = 2_048;
const sessions = new Map();
const clients = new Set();
const requestTimes = new Map();
let persistTimer;
let roundNumber = 1;
let phase = "open";
let phaseEndsAt = Date.now() + ROUND_OPEN_MS;
let roundBets = [];
let history = [];
let previousResult = null;
let writeChain = Promise.resolve();

const bots = [
  ["Linh Chi", "LC"], ["Minh Khang", "MK"], ["Bảo Ngọc", "BN"],
  ["Gia Huy", "GH"], ["Thảo My", "TM"], ["Đức Anh", "DA"],
  ["Khánh An", "KA"], ["Quỳnh Mai", "QM"], ["Tuấn Kiệt", "TK"],
];
const players = new Map();

function readState() {
  mkdirSync(DATA_DIR, { recursive: true });
  if (!existsSync(STATE_FILE)) return;
  try {
    const saved = JSON.parse(readFileSync(STATE_FILE, "utf8"));
    for (const player of saved.players ?? []) {
      if (player.id && typeof player.balance === "string" && /^\d+$/.test(player.balance)) {
        players.set(player.id, { ...player, balance: BigInt(player.balance), isBot: false });
      }
    }
    history = Array.isArray(saved.history) ? saved.history.slice(0, 12) : [];
  } catch (error) {
    console.error("Không đọc được dữ liệu điểm đã lưu:", error.message);
  }
}

function persistSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    const state = JSON.stringify({
      players: [...players.values()].filter((player) => !player.isBot).map(({ id, name, balance, transactions }) => ({
        id, name, balance: balance.toString(), transactions: transactions.slice(-40),
      })),
      history: history.slice(0, 12),
    });
    writeChain = writeChain.then(() => {
      const temp = `${STATE_FILE}.tmp`;
      writeFileSync(temp, state, { mode: 0o600 });
      renameSync(temp, STATE_FILE);
    }).catch((error) => console.error("Không lưu được dữ liệu điểm:", error.message));
  }, 100);
}

function makeId() {
  return randomBytes(18).toString("base64url");
}

function createPlayer(id, isBot = false, bot = null) {
  const player = {
    id,
    name: isBot ? bot[0] : `Khách-${id.slice(0, 4).toUpperCase()}`,
    short: isBot ? bot[1] : "K",
    balance: isBot ? BOT_MIN_BALANCE + BigInt(randomInt(0, 700_000_000)) : 200_000n,
    isBot,
    transactions: [],
  };
  players.set(id, player);
  if (!isBot) {
    player.transactions.push({ delta: "200000", reason: "Quà chào mừng", at: new Date().toISOString() });
    persistSoon();
  }
  return player;
}

for (let i = 0; i < bots.length; i += 1) createPlayer(`bot-${i + 1}`, true, bots[i]);
readState();

function getSession(req, res) {
  const cookie = req.headers.cookie?.split(";").map((item) => item.trim()).find((item) => item.startsWith("tp_session="));
  let id = cookie?.slice("tp_session=".length);
  if (!id || !/^[\w-]{20,40}$/.test(id)) {
    id = makeId();
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    res.setHeader("Set-Cookie", `tp_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}`);
  }
  let player = players.get(id);
  if (!player) player = createPlayer(id);
  sessions.set(id, player);
  return player;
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
    if (!res.write(data)) res.once("drain", () => {});
  }
}

function record(player, delta, reason) {
  player.transactions.push({ delta: delta.toString(), reason, at: new Date().toISOString(), round: roundNumber });
  if (player.transactions.length > 60) player.transactions.splice(0, player.transactions.length - 60);
  if (!player.isBot) persistSoon();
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
  for (const bet of roundBets) {
    const payout = settleBet(bet.side, bet.amount, outcome);
    if (payout > 0n) {
      bet.player.balance += payout;
      record(bet.player, payout, outcome === "triple" ? "Hoàn điểm khi bộ ba" : "Điểm nhận từ ván Kiên–Phi");
    }
    if (bet.player.isBot && bet.player.balance < BOT_MIN_BALANCE) bet.player.balance = BOT_MIN_BALANCE;
  }
  previousResult = { round: roundNumber, dice, total: dice.reduce((sum, die) => sum + die, 0), outcome };
  history.unshift(previousResult);
  history = history.slice(0, 12);
  persistSoon();
  setTimeout(broadcast, 2_200);
}

function scheduleBots() {
  for (const bot of bots.map((_, index) => players.get(`bot-${index + 1}`))) {
    setTimeout(() => {
      if (phase !== "open") return;
      const amount = BigInt(randomInt(1, 51)) * 100_000n;
      const side = randomInt(0, 2) === 0 ? "kien" : "phi";
      bot.balance = bot.balance > BOT_MIN_BALANCE + amount ? bot.balance - amount : BOT_MIN_BALANCE;
      record(bot, -amount, "Điểm tham gia trò chơi");
      roundBets.push({ player: bot, side, amount });
      broadcast();
    }, randomInt(2_000, ROUND_OPEN_MS - 2_000));
  }
}

function isRateLimited(id) {
  const now = Date.now();
  const recent = (requestTimes.get(id) ?? []).filter((time) => now - time < 10_000);
  if (recent.length >= 10) return true;
  recent.push(now);
  requestTimes.set(id, recent);
  return false;
}

async function readBody(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY_BYTES) throw new Error("Yêu cầu quá lớn.");
  }
  return JSON.parse(raw || "{}");
}

function validateOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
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
  let player;
  try {
    player = getSession(req, res);
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/api/state") {
      const state = snapshot();
      state.balance = player.balance.toString();
      state.name = player.name;
      state.myBets = roundBets.filter((bet) => bet.player.id === player.id).map((bet) => ({ side: bet.side, amount: bet.amount.toString() }));
      return send(res, 200, state);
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
      if (!amount || amount < BET_MIN || amount > BET_MAX) return send(res, 400, { error: `Số điểm hợp lệ từ ${BET_MIN.toString()} đến ${BET_MAX.toString()} Đ.` });
      if (side !== "kien" && side !== "phi") return send(res, 400, { error: "Vui lòng chọn KIÊN hoặc PHI." });
      if (amount > player.balance) return send(res, 400, { error: "Số dư Đồng không đủ." });
      player.balance -= amount;
      record(player, -amount, "Điểm tham gia trò chơi");
      roundBets.push({ player, side, amount });
      const state = snapshot();
      state.balance = player.balance.toString();
      state.name = player.name;
      broadcast();
      return send(res, 200, state);
    }
    if (req.method === "GET" && staticFile(url.pathname, res)) return;
    return send(res, 404, { error: "Không tìm thấy nội dung." });
  } catch (error) {
    console.error("Yêu cầu không thành công:", error.message);
    return send(res, error instanceof SyntaxError ? 400 : 500, { error: error instanceof SyntaxError ? "Dữ liệu không hợp lệ." : "Máy chủ gặp sự cố. Vui lòng thử lại." });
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
    clearTimeout(persistTimer);
    writeChain.finally(() => server.close(() => process.exit(0)));
  });
}
