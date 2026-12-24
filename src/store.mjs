import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { settleBet } from "./game.mjs";
import { ROOM_GAMES } from "./room-games.mjs";

const PASSWORD_BYTES = 64;
const PASSWORD_SALT_BYTES = 16;
const SCRYPT_OPTIONS = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const scryptAsync = promisify(scrypt);

export function normalizeUsername(value) {
  if (typeof value !== "string") return null;
  const username = value.trim().normalize("NFKC").toLocaleLowerCase("vi-VN");
  return /^[\p{L}\p{N}_-]{3,20}$/u.test(username) ? username : null;
}

export function validPassword(value) {
  return typeof value === "string" && value.length >= 10 && value.length <= 128;
}

export async function hashPassword(password, salt = randomBytes(PASSWORD_SALT_BYTES)) {
  const saltBytes = Buffer.isBuffer(salt) ? salt : Buffer.from(salt, "hex");
  const hash = await scryptAsync(password, saltBytes, PASSWORD_BYTES, SCRYPT_OPTIONS);
  return { salt: saltBytes.toString("hex"), hash: hash.toString("hex") };
}

export async function verifyPassword(password, salt, expectedHash) {
  const actual = (await hashPassword(password, Buffer.from(salt, "hex"))).hash;
  const actualBytes = Buffer.from(actual, "hex");
  const expectedBytes = Buffer.from(expectedHash, "hex");
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

export function hashSession(token) {
  return createHash("sha256").update(token).digest("hex");
}

function makeStoreId() {
  return randomBytes(18).toString("base64url");
}

export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        short TEXT NOT NULL,
        balance TEXT NOT NULL CHECK (balance GLOB '[0-9]*'),
        is_bot INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS accounts (
        player_id TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
        username TEXT NOT NULL COLLATE NOCASE UNIQUE,
        password_salt TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions(expires_at);
      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        delta TEXT NOT NULL,
        balance_after TEXT NOT NULL,
        reason TEXT NOT NULL,
        round_number INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS transactions_player_date_idx ON transactions(player_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS open_bets (
        id TEXT PRIMARY KEY,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        round_number INTEGER NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('kien', 'phi')),
        amount TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS open_bets_round_idx ON open_bets(round_number);
      CREATE TABLE IF NOT EXISTS bet_requests (
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        request_id TEXT NOT NULL,
        round_number INTEGER NOT NULL,
        side TEXT NOT NULL CHECK (side IN ('kien', 'phi')),
        amount TEXT NOT NULL,
        balance_after TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (player_id, request_id)
      );
      CREATE TABLE IF NOT EXISTS round_history (
        round_number INTEGER PRIMARY KEY,
        dice TEXT NOT NULL,
        total INTEGER NOT NULL,
        outcome TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS game_rooms (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        game TEXT NOT NULL,
        title TEXT NOT NULL,
        host_id TEXT NOT NULL REFERENCES players(id),
        status TEXT NOT NULL CHECK (status IN ('waiting', 'playing', 'finished')),
        visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private')),
        game_state TEXT,
        game_version INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS game_rooms_list_idx ON game_rooms(game, status, visibility, created_at DESC);
      CREATE TABLE IF NOT EXISTS room_players (
        room_id TEXT NOT NULL REFERENCES game_rooms(id) ON DELETE CASCADE,
        player_id TEXT NOT NULL REFERENCES players(id),
        seat INTEGER NOT NULL,
        ready INTEGER NOT NULL DEFAULT 0,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (room_id, player_id),
        UNIQUE (room_id, seat)
      );
      CREATE INDEX IF NOT EXISTS room_players_player_idx ON room_players(player_id);
      CREATE TABLE IF NOT EXISTS room_spectators (
        room_id TEXT NOT NULL REFERENCES game_rooms(id) ON DELETE CASCADE,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (room_id, player_id)
      );
      CREATE TABLE IF NOT EXISTS room_chat (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL REFERENCES game_rooms(id) ON DELETE CASCADE,
        player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS room_chat_room_date_idx ON room_chat(room_id, created_at DESC);
    `);
    const roomColumns = this.db.prepare("PRAGMA table_info(game_rooms)").all();
    if (!roomColumns.some((column) => column.name === "game_version")) {
      this.db.exec("ALTER TABLE game_rooms ADD COLUMN game_version INTEGER NOT NULL DEFAULT 0");
    }
    this.statements = {
      getPlayer: this.db.prepare("SELECT id, name, short, balance, is_bot FROM players WHERE id = ?"),
      getSession: this.db.prepare("SELECT player_id FROM sessions WHERE token_hash = ? AND expires_at > ?"),
      createSession: this.db.prepare("INSERT OR REPLACE INTO sessions(token_hash, player_id, expires_at) VALUES (?, ?, ?)"),
      deleteSession: this.db.prepare("DELETE FROM sessions WHERE token_hash = ?"),
      deleteExpiredSessions: this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?"),
      getAccount: this.db.prepare("SELECT a.player_id, a.username, a.password_salt, a.password_hash, p.balance FROM accounts a JOIN players p ON p.id = a.player_id WHERE a.username = ? COLLATE NOCASE"),
      getAccountForPlayer: this.db.prepare("SELECT username FROM accounts WHERE player_id = ?"),
      addAccount: this.db.prepare("INSERT INTO accounts(player_id, username, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?)"),
      addPlayer: this.db.prepare("INSERT INTO players(id, name, short, balance, is_bot, created_at) VALUES (?, ?, ?, ?, ?, ?)"),
      setPlayerName: this.db.prepare("UPDATE players SET name = ?, short = ? WHERE id = ?"),
      addTransaction: this.db.prepare("INSERT INTO transactions(id, player_id, delta, balance_after, reason, round_number, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
      getTransactions: this.db.prepare("SELECT delta, balance_after, reason, round_number, created_at FROM transactions WHERE player_id = ? ORDER BY rowid DESC LIMIT ?"),
      getHistory: this.db.prepare("SELECT round_number, dice, total, outcome FROM round_history ORDER BY round_number DESC LIMIT ?"),
      addHistory: this.db.prepare("INSERT OR REPLACE INTO round_history(round_number, dice, total, outcome, created_at) VALUES (?, ?, ?, ?, ?)"),
      maxRound: this.db.prepare("SELECT COALESCE(MAX(round_number), 0) AS round_number FROM round_history"),
      openBets: this.db.prepare("SELECT id, player_id, round_number, side, amount FROM open_bets ORDER BY rowid"),
      roundBets: this.db.prepare("SELECT id, player_id, round_number, side, amount FROM open_bets WHERE round_number = ?"),
      deleteBet: this.db.prepare("DELETE FROM open_bets WHERE id = ?"),
      insertBet: this.db.prepare("INSERT INTO open_bets(id, player_id, round_number, side, amount, created_at) VALUES (?, ?, ?, ?, ?, ?)"),
      getBetRequest: this.db.prepare("SELECT round_number, side, amount, balance_after FROM bet_requests WHERE player_id = ? AND request_id = ?"),
      addBetRequest: this.db.prepare("INSERT INTO bet_requests(player_id, request_id, round_number, side, amount, balance_after, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
      updateBalance: this.db.prepare("UPDATE players SET balance = ? WHERE id = ?"),
    };
  }

  addPlayer({ id, name, short, balance, isBot = false }) {
    const now = new Date().toISOString();
    this.statements.addPlayer.run(id, name, short, BigInt(balance).toString(), isBot ? 1 : 0, now);
  }

  getPlayer(id) {
    const row = this.statements.getPlayer.get(id);
    if (!row) return null;
    return { ...row, balance: BigInt(row.balance), isBot: Boolean(row.is_bot) };
  }

  createRoom({ id, code, game, title, hostId, visibility }) {
    const limits = ROOM_GAMES[game];
    if (!limits) throw new Error("Trò chơi không được hỗ trợ.");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(`
        INSERT INTO game_rooms(id, code, game, title, host_id, status, visibility, created_at)
        VALUES (?, ?, ?, ?, ?, 'waiting', ?, ?)
      `).run(id, code, game, title, hostId, visibility, new Date().toISOString());
      this.db.prepare(`
        INSERT INTO room_players(room_id, player_id, seat, ready, joined_at)
        VALUES (?, ?, 0, 1, ?)
      `).run(id, hostId, new Date().toISOString());
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.roomById(id);
  }

  roomById(id) {
    const room = this.db.prepare(`
      SELECT id, code, game, title, host_id, status, visibility, game_state, game_version, created_at
      FROM game_rooms WHERE id = ?
    `).get(id);
    if (!room) return null;
    return { ...room, gameVersion: room.game_version, gameState: room.game_state ? JSON.parse(room.game_state) : null, players: this.roomPlayers(id) };
  }

  roomByCode(code) {
    const room = this.db.prepare("SELECT id FROM game_rooms WHERE code = ?").get(code.toUpperCase());
    return room ? this.roomById(room.id) : null;
  }

  roomForPlayer(roomId, playerId) {
    return this.db.prepare(`
      SELECT rp.seat, rp.ready, rp.joined_at, p.name, p.short, p.is_bot
      FROM room_players rp JOIN players p ON p.id = rp.player_id
      WHERE rp.room_id = ? AND rp.player_id = ?
    `).get(roomId, playerId) ?? null;
  }

  roomPlayers(roomId) {
    return this.db.prepare(`
      SELECT rp.player_id AS id, p.name, p.short, p.is_bot AS isBot, rp.seat, rp.ready
      FROM room_players rp JOIN players p ON p.id = rp.player_id
      WHERE rp.room_id = ? ORDER BY rp.seat
    `).all(roomId).map((player) => ({ ...player, isBot: Boolean(player.isBot), ready: Boolean(player.ready) }));
  }

  roomSpectators(roomId) {
    return this.db.prepare(`
      SELECT rs.player_id AS id, p.name, p.short, p.is_bot AS isBot, rs.joined_at
      FROM room_spectators rs JOIN players p ON p.id = rs.player_id
      WHERE rs.room_id = ? ORDER BY rs.joined_at
    `).all(roomId).map((spectator) => ({ ...spectator, isBot: Boolean(spectator.isBot) }));
  }

  roomChat(roomId, limit = 50) {
    return this.db.prepare(`
      SELECT c.id, c.player_id AS playerId, c.message, c.created_at AS createdAt, p.name, p.short, p.is_bot AS isBot
      FROM room_chat c JOIN players p ON p.id = c.player_id
      WHERE c.room_id = ? ORDER BY c.created_at DESC LIMIT ?
    `).all(roomId, limit).map((message) => ({ ...message, isBot: Boolean(message.isBot) })).reverse();
  }

  addRoomSpectator(roomId, playerId) {
    this.db.prepare(`
      INSERT OR IGNORE INTO room_spectators(room_id, player_id, joined_at) VALUES (?, ?, ?)
    `).run(roomId, playerId, new Date().toISOString());
    return this.roomById(roomId);
  }

  addRoomChat(roomId, playerId, message) {
    const cleaned = String(message).trim().slice(0, 240);
    if (!cleaned) return { error: "Tin nhắn không được để trống." };
    if (!this.roomForPlayer(roomId, playerId) && !this.roomSpectator(roomId, playerId)) {
      return { error: "Bạn không ở trong phòng." };
    }
    this.db.prepare(`
      INSERT INTO room_chat(id, room_id, player_id, message, created_at) VALUES (?, ?, ?, ?, ?)
    `).run(makeStoreId(), roomId, playerId, cleaned, new Date().toISOString());
    return { chat: this.roomChat(roomId) };
  }

  roomSpectator(roomId, playerId) {
    return this.db.prepare(`
      SELECT player_id FROM room_spectators WHERE room_id = ? AND player_id = ?
    `).get(roomId, playerId) ?? null;
  }

  listPlayingRooms() {
    return this.db.prepare(`
      SELECT id FROM game_rooms WHERE status = 'playing' ORDER BY created_at
    `).all().map((row) => this.roomById(row.id)).filter(Boolean);
  }

  listRooms(game) {
    return this.db.prepare(`
      SELECT r.id, r.code, r.game, r.title, r.host_id, host.name AS host_name,
        r.status, r.visibility, r.created_at, COUNT(rp.player_id) AS player_count
      FROM game_rooms r
      JOIN players host ON host.id = r.host_id
      JOIN room_players rp ON rp.room_id = r.id
      WHERE r.game = ? AND r.visibility = 'public' AND r.status = 'waiting'
      GROUP BY r.id ORDER BY r.created_at DESC LIMIT 50
    `).all(game).map((room) => ({
      ...room,
      minPlayers: ROOM_GAMES[room.game].min,
      maxPlayers: ROOM_GAMES[room.game].max,
    }));
  }

  joinRoom(roomId, playerId) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const room = this.db.prepare("SELECT game, status FROM game_rooms WHERE id = ?").get(roomId);
      if (!room) {
        this.db.exec("ROLLBACK");
        return { error: "Không tìm thấy phòng." };
      }
      const existing = this.roomForPlayer(roomId, playerId);
      if (existing) {
        this.db.exec("COMMIT");
        return { room: this.roomById(roomId), alreadyJoined: true };
      }
      if (room.status !== "waiting") {
        this.db.exec("ROLLBACK");
        return { error: "Ván đã bắt đầu, không thể tham gia ghế chơi." };
      }
      const max = ROOM_GAMES[room.game].max;
      const occupied = this.db.prepare("SELECT seat FROM room_players WHERE room_id = ? ORDER BY seat").all(roomId);
      if (occupied.length >= max) {
        this.db.exec("ROLLBACK");
        return { error: "Phòng đã đủ người." };
      }
      const used = new Set(occupied.map((entry) => entry.seat));
      let seat = 0;
      while (used.has(seat)) seat += 1;
      this.db.prepare(`
        INSERT INTO room_players(room_id, player_id, seat, ready, joined_at) VALUES (?, ?, ?, 0, ?)
      `).run(roomId, playerId, seat, new Date().toISOString());
      this.db.exec("COMMIT");
      return { room: this.roomById(roomId), alreadyJoined: false };
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  setRoomReady(roomId, playerId, ready) {
    const room = this.db.prepare("SELECT status FROM game_rooms WHERE id = ?").get(roomId);
    if (!room) return { error: "Không tìm thấy phòng." };
    if (room.status !== "waiting") return { error: "Phòng không còn ở trạng thái chờ." };
    const result = this.db.prepare("UPDATE room_players SET ready = ? WHERE room_id = ? AND player_id = ?")
      .run(ready ? 1 : 0, roomId, playerId);
    if (!result.changes) return { error: "Bạn chưa tham gia phòng." };
    return { room: this.roomById(roomId) };
  }

  addRoomBot(roomId, botId) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const room = this.db.prepare("SELECT game, status, host_id FROM game_rooms WHERE id = ?").get(roomId);
      if (!room) {
        this.db.exec("ROLLBACK");
        return { error: "Không tìm thấy phòng." };
      }
      if (room.status !== "waiting") {
        this.db.exec("ROLLBACK");
        return { error: "Chỉ thêm BOT khi phòng đang chờ." };
      }
      const bot = this.getPlayer(botId);
      if (!bot?.isBot) {
        this.db.exec("ROLLBACK");
        return { error: "Người chơi không phải BOT." };
      }
      if (this.roomForPlayer(roomId, botId)) {
        this.db.exec("COMMIT");
        return { room: this.roomById(roomId), alreadyAdded: true };
      }
      const limits = ROOM_GAMES[room.game];
      const occupied = this.roomPlayers(roomId);
      if (occupied.length >= limits.max) {
        this.db.exec("ROLLBACK");
        return { error: "Phòng đã đủ người." };
      }
      const used = new Set(occupied.map((entry) => entry.seat));
      let seat = 0;
      while (used.has(seat)) seat += 1;
      this.db.prepare(`
        INSERT INTO room_players(room_id, player_id, seat, ready, joined_at) VALUES (?, ?, ?, 1, ?)
      `).run(roomId, botId, seat, new Date().toISOString());
      this.db.exec("COMMIT");
      return { room: this.roomById(roomId) };
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  removeRoomBot(roomId, hostId, botId) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const room = this.db.prepare("SELECT host_id, status FROM game_rooms WHERE id = ?").get(roomId);
      if (!room) {
        this.db.exec("ROLLBACK");
        return { error: "Không tìm thấy phòng." };
      }
      if (room.host_id !== hostId) {
        this.db.exec("ROLLBACK");
        return { error: "Chỉ Host mới được quản lý BOT." };
      }
      if (room.status !== "waiting") {
        this.db.exec("ROLLBACK");
        return { error: "Không thể xóa BOT sau khi ván bắt đầu." };
      }
      const bot = this.getPlayer(botId);
      if (!bot?.isBot) {
        this.db.exec("ROLLBACK");
        return { error: "Người chơi không phải BOT." };
      }
      this.db.prepare("DELETE FROM room_players WHERE room_id = ? AND player_id = ?").run(roomId, botId);
      this.db.exec("COMMIT");
      return { room: this.roomById(roomId) };
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  startRoom(roomId, playerId, gameState) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const room = this.db.prepare("SELECT game, host_id, status FROM game_rooms WHERE id = ?").get(roomId);
      if (!room) {
        this.db.exec("ROLLBACK");
        return { error: "Không tìm thấy phòng." };
      }
      if (room.host_id !== playerId) {
        this.db.exec("ROLLBACK");
        return { error: "Chỉ Host mới được bắt đầu ván." };
      }
      if (room.status !== "waiting") {
        this.db.exec("ROLLBACK");
        return { error: "Ván đã bắt đầu." };
      }
      const players = this.roomPlayers(roomId);
      const limits = ROOM_GAMES[room.game];
      if (players.length < limits.min || players.length > limits.max) {
        this.db.exec("ROLLBACK");
        return { error: `Cần từ ${limits.min} đến ${limits.max} người để bắt đầu.` };
      }
      if (players.some((player) => !player.ready)) {
        this.db.exec("ROLLBACK");
        return { error: "Tất cả người chơi cần sẵn sàng trước khi bắt đầu." };
      }
      this.db.prepare("UPDATE game_rooms SET status = 'playing', game_state = ?, game_version = game_version + 1 WHERE id = ?")
        .run(JSON.stringify(gameState), roomId);
      this.db.exec("COMMIT");
      return { room: this.roomById(roomId) };
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  updateRoomGame(roomId, expectedStatus, expectedVersion, gameState, status = expectedStatus) {
    const result = this.db.prepare("UPDATE game_rooms SET game_state = ?, status = ?, game_version = game_version + 1 WHERE id = ? AND status = ? AND game_version = ?")
      .run(JSON.stringify(gameState), status, roomId, expectedStatus, expectedVersion);
    return result.changes > 0;
  }

  leaveRoom(roomId, playerId) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const room = this.db.prepare("SELECT host_id, status FROM game_rooms WHERE id = ?").get(roomId);
      if (!room) {
        this.db.exec("ROLLBACK");
        return { error: "Không tìm thấy phòng." };
      }
      if (room.status === "playing") {
        this.db.exec("ROLLBACK");
        return { error: "Không thể rời ghế khi ván đang diễn ra." };
      }
      this.db.prepare("DELETE FROM room_players WHERE room_id = ? AND player_id = ?").run(roomId, playerId);
      const remaining = this.roomPlayers(roomId);
      if (!remaining.length) {
        this.db.prepare("DELETE FROM game_rooms WHERE id = ?").run(roomId);
        this.db.exec("COMMIT");
        return { closed: true };
      }
      if (room.host_id === playerId) {
        this.db.prepare("UPDATE game_rooms SET host_id = ? WHERE id = ?").run(remaining[0].id, roomId);
      }
      this.db.exec("COMMIT");
      return { room: this.roomById(roomId) };
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  listBots() {
    return this.db.prepare("SELECT id, name, short, balance, is_bot FROM players WHERE is_bot = 1 ORDER BY id").all()
      .map((row) => ({ ...row, balance: BigInt(row.balance), isBot: true }));
  }

  createGuestSession(token, guest) {
    return this.createPlayerSession(token, guest, true);
  }

  createPlayerSession(token, guest, welcomeGrant) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.addPlayer(guest);
      if (welcomeGrant) {
        this.addTransaction({ playerId: guest.id, delta: 200_000n, balance: 200_000n, reason: "Quà chào mừng", round: null });
      }
      this.createSession(token, guest.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getPlayer(guest.id);
  }

  createSession(tokenHash, playerId) {
    this.statements.createSession.run(tokenHash, playerId, Date.now() + 30 * 24 * 60 * 60 * 1_000);
  }

  getSessionPlayer(tokenHash) {
    const row = this.statements.getSession.get(tokenHash, Date.now());
    return row ? this.getPlayer(row.player_id) : null;
  }

  rotateSession(previousTokenHash, nextTokenHash, playerId) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.deleteSession(previousTokenHash);
      this.createSession(nextTokenHash, playerId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  deleteSession(tokenHash) {
    this.statements.deleteSession.run(tokenHash);
  }

  cleanupSessions() {
    this.statements.deleteExpiredSessions.run(Date.now());
  }

  async register(playerId, username, password) {
    const canonicalUsername = normalizeUsername(username);
    if (!canonicalUsername) return false;
    const credentials = await hashPassword(password);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.statements.addAccount.run(playerId, canonicalUsername, credentials.salt, credentials.hash, new Date().toISOString());
      this.statements.setPlayerName.run(canonicalUsername, canonicalUsername.slice(0, 2).toUpperCase(), playerId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      if (String(error.message).includes("UNIQUE constraint failed: accounts.username")) return false;
      if (String(error.message).includes("UNIQUE constraint failed: accounts.player_id")) return false;
      throw error;
    }
    return true;
  }

  async authenticate(username, password) {
    const canonicalUsername = normalizeUsername(username);
    if (!canonicalUsername) {
      await hashPassword(password, Buffer.alloc(PASSWORD_SALT_BYTES));
      return null;
    }
    const row = this.statements.getAccount.get(canonicalUsername);
    if (!row) {
      await hashPassword(password, Buffer.alloc(PASSWORD_SALT_BYTES));
      return null;
    }
    if (!await verifyPassword(password, row.password_salt, row.password_hash)) return null;
    return { id: row.player_id, name: row.username, balance: BigInt(row.balance) };
  }

  usernameForPlayer(playerId) {
    return this.statements.getAccountForPlayer.get(playerId)?.username ?? null;
  }

  applyDelta(playerId, delta, reason, roundNumber = null) {
    const change = BigInt(delta);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const row = this.statements.getPlayer.get(playerId);
      if (!row) throw new Error("Không tìm thấy người chơi.");
      const current = BigInt(row.balance);
      const next = current + change;
      if (next < 0n) {
        this.db.exec("ROLLBACK");
        return null;
      }
      this.db.prepare("UPDATE players SET balance = ? WHERE id = ?").run(next.toString(), playerId);
      this.addTransaction({ playerId, delta: change, balance: next, reason, round: roundNumber });
      this.db.exec("COMMIT");
      return next;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  placeBet(playerId, amount, side, roundNumber, requestId) {
    const stake = BigInt(amount);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.statements.getBetRequest.get(playerId, requestId);
      if (previous) {
        if (previous.side !== side || previous.amount !== stake.toString()) {
          this.db.exec("ROLLBACK");
          return { conflict: true };
        }
        this.db.exec("COMMIT");
        return {
          balance: BigInt(previous.balance_after),
          replayed: true,
          stale: previous.round_number !== roundNumber,
        };
      }
      const row = this.statements.getPlayer.get(playerId);
      if (!row) throw new Error("Không tìm thấy người chơi.");
      const balance = BigInt(row.balance);
      if (stake > balance) {
        this.db.exec("ROLLBACK");
        return { insufficient: true };
      }
      const next = balance - stake;
      this.statements.updateBalance.run(next.toString(), playerId);
      this.addTransaction({ playerId, delta: -stake, balance: next, reason: "Điểm tham gia trò chơi", round: roundNumber });
      const id = randomBytes(16).toString("hex");
      this.statements.insertBet.run(id, playerId, roundNumber, side, stake.toString(), new Date().toISOString());
      this.statements.addBetRequest.run(playerId, requestId, roundNumber, side, stake.toString(), next.toString(), new Date().toISOString());
      this.db.exec("COMMIT");
      return { balance: next, replayed: false, stale: false };
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  settleRound(result) {
    const { round: roundNumber, outcome } = result;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const bets = this.statements.roundBets.all(roundNumber);
      for (const bet of bets) {
        const row = this.statements.getPlayer.get(bet.player_id);
        if (!row) throw new Error("Không tìm thấy người chơi trong lượt cược.");
        const stake = BigInt(bet.amount);
        const payout = settleBet(bet.side, stake, outcome);
        if (payout > 0n) {
          const next = BigInt(row.balance) + payout;
          this.statements.updateBalance.run(next.toString(), bet.player_id);
          this.addTransaction({
            playerId: bet.player_id,
            delta: payout,
            balance: next,
            reason: outcome === "triple" ? "Hoàn điểm khi bộ ba" : "Điểm nhận từ ván Kiên–Phi",
            round: roundNumber,
          });
        }
        this.statements.deleteBet.run(bet.id);
      }
      this.statements.addHistory.run(
        result.round,
        JSON.stringify(result.dice),
        result.total,
        result.outcome,
        new Date().toISOString(),
      );
      this.db.exec("COMMIT");
      return bets;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  refundOpenBets() {
    const bets = this.statements.openBets.all();
    if (!bets.length) return 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const bet of bets) {
        const row = this.statements.getPlayer.get(bet.player_id);
        if (!row) throw new Error("Không tìm thấy người chơi để hoàn điểm.");
        const amount = BigInt(bet.amount);
        const next = BigInt(row.balance) + amount;
        this.statements.updateBalance.run(next.toString(), bet.player_id);
        this.addTransaction({
          playerId: bet.player_id,
          delta: amount,
          balance: next,
          reason: "Hoàn điểm do phiên bị gián đoạn",
          round: bet.round_number,
        });
        this.statements.deleteBet.run(bet.id);
      }
      this.db.exec("COMMIT");
      return bets.length;
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  addTransaction({ playerId, delta, balance, reason, round, createdAt }) {
    this.statements.addTransaction.run(
      randomBytes(16).toString("hex"),
      playerId,
      BigInt(delta).toString(),
      BigInt(balance).toString(),
      reason,
      round,
      createdAt ?? new Date().toISOString(),
    );
  }

  transactionsFor(playerId) {
    return this.statements.getTransactions.all(playerId, 40).map((row) => ({
      delta: row.delta,
      balanceAfter: row.balance_after,
      reason: row.reason,
      round: row.round_number,
      at: row.created_at,
    }));
  }

  addRound(result) {
    this.statements.addHistory.run(result.round, JSON.stringify(result.dice), result.total, result.outcome, new Date().toISOString());
  }

  recentRounds(limit = 12) {
    return this.statements.getHistory.all(limit).map((row) => ({
      round: row.round_number,
      dice: JSON.parse(row.dice),
      total: row.total,
      outcome: row.outcome,
    }));
  }

  nextRoundNumber() {
    return Number(this.statements.maxRound.get().round_number) + 1;
  }

  migrateLegacyState(saved) {
    if (!Array.isArray(saved?.players)) return;
    for (const old of saved.players) {
      if (!old?.id || !/^\d+$/.test(old.balance) || this.getPlayer(old.id)) continue;
      this.addPlayer({ id: old.id, name: old.name, short: old.short ?? "K", balance: BigInt(old.balance) });
      const legacyTransactions = Array.isArray(old.transactions) ? old.transactions : [];
      const reconstructed = new Array(legacyTransactions.length);
      let balance = BigInt(old.balance);
      for (let index = legacyTransactions.length - 1; index >= 0; index -= 1) {
        const transaction = legacyTransactions[index];
        const delta = BigInt(transaction.delta ?? 0);
        reconstructed[index] = { transaction, delta, balanceAfter: balance };
        balance -= delta;
      }
      for (const { transaction, delta, balanceAfter } of reconstructed) {
        this.addTransaction({
          playerId: old.id,
          delta,
          balance: balanceAfter,
          reason: transaction.reason ?? "Giao dịch cũ",
          round: transaction.round ?? null,
          createdAt: transaction.at,
        });
      }
    }
    for (const item of saved.history ?? []) {
      if (Number.isInteger(item.round) && Array.isArray(item.dice)) this.addRound(item);
    }
  }

  close() {
    this.db.close();
  }
}
