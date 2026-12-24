import test from "node:test";
import assert from "node:assert/strict";
import { hashSession, normalizeUsername, Store, validPassword } from "../src/store.mjs";
import { createGameState } from "../src/room-games.mjs";

function createStore() {
  return new Store(":memory:");
}

test("guest session persists and welcome points are granted once", () => {
  const store = createStore();
  try {
    const tokenHash = hashSession("guest-token");
    const player = store.createGuestSession(tokenHash, {
      id: "guest-1",
      name: "Khách-ABCD",
      short: "K",
      balance: 200_000n,
    });
    assert.equal(player.balance, 200_000n);
    assert.equal(store.getSessionPlayer(tokenHash).id, "guest-1");
    assert.equal(store.transactionsFor("guest-1").length, 1);
    assert.equal(store.transactionsFor("guest-1")[0].delta, "200000");
  } finally {
    store.close();
  }
});

test("registration binds guest points to a unique account with a password hash", async () => {
  const store = createStore();
  try {
    const oldToken = hashSession("guest-token");
    const nextToken = hashSession("next-auth-token");
    store.createGuestSession(oldToken, {
      id: "guest-2",
      name: "Khách-DCBA",
      short: "K",
      balance: 200_000n,
    });
    store.addPlayer({ id: "other-player", name: "Other", short: "O", balance: 200_000n });
    assert.equal(await store.register("guest-2", "Lan_Nguyen", "mot-mat-khau-dai"), true);
    assert.equal(await store.register("other-player", "lan_nguyen", "mot-mat-khau-dai"), false);
    assert.equal((await store.authenticate("Lan_Nguyen", "mot-mat-khau-dai")).id, "guest-2");
    assert.equal(await store.authenticate("Lan_Nguyen", "sai-mat-khau"), null);
    store.rotateSession(oldToken, nextToken, "guest-2");
    assert.equal(store.getSessionPlayer(oldToken), null);
    assert.equal(store.getSessionPlayer(nextToken).id, "guest-2");
    assert.equal(store.getPlayer("guest-2").balance, 200_000n);
    assert.equal(store.usernameForPlayer("guest-2"), "lan_nguyen");
  } finally {
    store.close();
  }
});

test("wallet updates are atomic, persisted, and cannot spend a negative balance", () => {
  const store = createStore();
  try {
    store.createGuestSession(hashSession("guest-token"), {
      id: "guest-3",
      name: "Khách-EFGH",
      short: "K",
      balance: 200_000n,
    });
    assert.equal(store.applyDelta("guest-3", -150_000n, "Điểm tham gia", 4), 50_000n);
    assert.equal(store.applyDelta("guest-3", -50_001n, "Vượt số dư", 4), null);
    assert.equal(store.getPlayer("guest-3").balance, 50_000n);
    assert.equal(store.transactionsFor("guest-3")[0].balanceAfter, "50000");
  } finally {
    store.close();
  }
});

test("open bets settle atomically and interrupted bets are refunded", () => {
  const store = createStore();
  try {
    store.createGuestSession(hashSession("guest-token"), {
      id: "guest-4",
      name: "Khách-IJKL",
      short: "K",
      balance: 200_000n,
    });
    assert.equal(store.placeBet("guest-4", 50_000n, "kien", 8, "request-1").balance, 150_000n);
    assert.equal(store.refundOpenBets(), 1);
    assert.equal(store.getPlayer("guest-4").balance, 200_000n);
    assert.equal(store.transactionsFor("guest-4")[0].reason, "Hoàn điểm do phiên bị gián đoạn");

    const placed = store.placeBet("guest-4", 25_000n, "phi", 9, "request-2");
    assert.equal(placed.balance, 175_000n);
    assert.equal(store.placeBet("guest-4", 25_000n, "phi", 9, "request-2").replayed, true);
    assert.equal(store.placeBet("guest-4", 25_000n, "kien", 9, "request-2").conflict, true);
    assert.equal(store.getPlayer("guest-4").balance, 175_000n);
    store.settleRound({ round: 9, dice: [4, 3, 3], total: 10, outcome: "phi" });
    assert.equal(store.getPlayer("guest-4").balance, 225_000n);
    assert.equal(store.refundOpenBets(), 0);
    assert.equal(store.recentRounds()[0].round, 9);
    assert.deepEqual(store.recentRounds()[0].dice, [4, 3, 3]);
  } finally {
    store.close();
  }
});

test("legacy player balances and transaction snapshots migrate consistently", () => {
  const store = createStore();
  try {
    const legacy = {
      players: [{
        id: "legacy-player",
        name: "Khách-OLD",
        balance: "250000",
        transactions: [
          { delta: "200000", reason: "Quà chào mừng", at: "2026-01-01T00:00:00.000Z" },
          { delta: "50000", reason: "Điểm cộng", at: "2026-01-02T00:00:00.000Z" },
        ],
      }],
      history: [{ round: 3, dice: [1, 2, 3], total: 6, outcome: "phi" }],
    };
    store.migrateLegacyState(legacy);
    store.migrateLegacyState(legacy);
    assert.equal(store.getPlayer("legacy-player").balance, 250_000n);
    assert.deepEqual(store.transactionsFor("legacy-player").map((transaction) => transaction.balanceAfter), ["250000", "200000"]);
    assert.equal(store.transactionsFor("legacy-player").length, 2);
    assert.equal(store.recentRounds()[0].round, 3);
  } finally {
    store.close();
  }
});

test("room seats are atomic, limited, host-controlled and ready-gated", () => {
  const store = createStore();
  try {
    for (const id of ["host", "p1", "p2", "p3", "extra"]) {
      store.addPlayer({ id, name: id, short: id[0].toUpperCase(), balance: 200_000n });
    }
    const room = store.createRoom({
      id: "room-1", code: "ABC234", game: "tienlen", title: "Bàn bạn bè", hostId: "host", visibility: "public",
    });
    assert.equal(room.host_id, "host");
    assert.equal(store.joinRoom(room.id, "p1").room.players.length, 2);
    assert.equal(store.joinRoom(room.id, "p2").room.players.length, 3);
    assert.equal(store.joinRoom(room.id, "p3").room.players.length, 4);
    assert.match(store.joinRoom(room.id, "extra").error, /đủ người/);
    assert.match(store.startRoom(room.id, "p1", {}).error, /Host/);
    for (const id of ["p1", "p2", "p3"]) assert.equal(store.setRoomReady(room.id, id, true).room.players.find((p) => p.id === id).ready, true);
    const started = store.startRoom(room.id, "host", createGameState("tienlen", ["host", "p1", "p2", "p3"], () => 0));
    assert.equal(started.room.status, "playing");
    assert.equal(started.room.gameVersion, 1);
    assert.deepEqual(store.listRooms("tienlen"), []);
  } finally {
    store.close();
  }
});

test("room bots, spectators and chat are persisted", () => {
   const store = createStore();
   try {
     for (const id of ["host", "bot-1", "viewer"]) {
       store.addPlayer({ id, name: id, short: id[0].toUpperCase(), balance: 800_000_000n, isBot: id === "bot-1" });
     }
     const room = store.createRoom({
       id: "room-chat", code: "CHAT23", game: "baucua", title: "Room chat", hostId: "host", visibility: "public",
     });
     assert.equal(store.addRoomBot(room.id, "bot-1").room.players.length, 2);
     assert.equal(store.roomSpectator(room.id, "viewer"), null);
     store.addRoomSpectator(room.id, "viewer");
     assert.equal(store.roomSpectator(room.id, "viewer").player_id, "viewer");
     assert.equal(store.addRoomChat(room.id, "viewer", "xin chào").error, undefined);
     assert.equal(store.roomChat(room.id)[0].message, "xin chào");
     assert.match(store.removeRoomBot(room.id, "viewer", "bot-1").error, /Host/);
     assert.equal(store.removeRoomBot(room.id, "host", "bot-1").room.players.length, 1);
   } finally {
     store.close();
  }
});

test("username and password validation reject invalid inputs", () => {
  assert.equal(normalizeUsername(" Người_Chơi "), "người_chơi");
  assert.equal(normalizeUsername("NGƯỜI_CHƠI"), "người_chơi");
  assert.equal(normalizeUsername("x"), null);
  assert.equal(normalizeUsername("invalid name"), null);
  assert.equal(validPassword("a".repeat(10)), true);
  assert.equal(validPassword("short"), false);
  assert.equal(validPassword("a".repeat(129)), false);
});
