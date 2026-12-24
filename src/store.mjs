import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { settleBet } from "./game.mjs";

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
    `);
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
