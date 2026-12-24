import test from "node:test";
import assert from "node:assert/strict";
import { applyGameAction, createGameState, gameRules, publicGameState, ROOM_GAMES } from "../src/room-games.mjs";

const stableRandom = () => 0;

test("room player limits match the game configuration", () => {
  assert.deepEqual(Object.fromEntries(Object.entries(ROOM_GAMES).map(([key, value]) => [key, [value.min, value.max]])), {
    tienlen: [4, 4], xidach: [2, 15], baucua: [2, 10], loto: [2, 20], masoi: [5, 16],
  });
  assert.throws(() => createGameState("tienlen", ["a", "b", "c"], stableRandom));
});

test("Tiến lên deals a standard deck and only exposes the viewer's hand", () => {
  const state = createGameState("tienlen", ["a", "b", "c", "d"], stableRandom);
  assert.deepEqual(state.players.map((player) => state.hands[player].length), [13, 13, 13, 13]);
  assert.equal(new Set(state.players.flatMap((player) => state.hands[player].map((card) => `${card.rank}${card.suit}`))).size, 52);
  const view = publicGameState(state, "a");
  assert.equal(view.hands.a.length, 13);
  assert.deepEqual(view.hands.b, { count: 13 });
  assert.equal(gameRules.classifyTienLenPlay([{ rank: "5", suit: "S" }, { rank: "6", suit: "C" }, { rank: "7", suit: "D" }]).kind, "straight");
});

test("Tiến lên validates card ownership, turn order, combination and pass progression", () => {
  const state = createGameState("tienlen", ["a", "b", "c", "d"], stableRandom);
  const start = state.currentPlayer;
  const card = state.hands[start][0];
  const previous = state.hands[state.players.find((id) => id !== start)].at(-1);
  assert.throws(() => applyGameAction(state, "not-a-player", { type: "pass" }, stableRandom));
  applyGameAction(state, start, { type: "play", cards: [card] }, stableRandom);
  const next = state.currentPlayer;
  assert.notEqual(next, start);
  applyGameAction(state, next, { type: "pass" }, stableRandom);
  assert.equal(state.passes.length, 1);
  for (const player of state.players.filter((id) => id !== start && id !== next)) {
    applyGameAction(state, player, { type: "pass" }, stableRandom);
  }
  assert.equal(state.currentPlayer, start);
  assert.equal(state.trick, null);
  assert.ok(previous);
});

test("Xì dách scores aces as eleven unless the hand would bust", () => {
  assert.equal(gameRules.scoreBlackjack([{ rank: "A", suit: "S" }, { rank: "9", suit: "D" }]), 20);
  assert.equal(gameRules.scoreBlackjack([{ rank: "A", suit: "S" }, { rank: "9", suit: "D" }, { rank: "5", suit: "C" }]), 15);
  const state = createGameState("xidach", ["a", "b"], stableRandom);
  assert.equal("deck" in publicGameState(state, "a"), false);
});

test("Bầu cua hides predictions until result and validates a server-side reveal", () => {
  const state = createGameState("baucua", ["a", "b"], stableRandom);
  applyGameAction(state, "a", { type: "predict", animal: "bầu" }, stableRandom);
  assert.equal(publicGameState(state, "b").predictions, undefined);
  applyGameAction(state, "b", { type: "predict", animal: "cua" }, stableRandom);
  assert.throws(() => applyGameAction(state, "b", { type: "roll" }, stableRandom));
  applyGameAction(state, "a", { type: "roll" }, stableRandom);
  assert.equal(state.dice.length, 3);
  assert.deepEqual(state.result, { a: 3, b: 0 });
});

test("Lô tô gives each of twenty players a distinct valid fifteen-number board", () => {
  const players = Array.from({ length: 20 }, (_, index) => `p${index}`);
  const state = createGameState("loto", players, stableRandom);
  assert.equal(state.tickets.p19.flat().length, 15);
  assert.equal(new Set(state.tickets.p19.flat()).size, 15);
  assert.ok(state.tickets.p19.flat().every((number) => number >= 1 && number <= 90));
  assert.equal(publicGameState(state, "p0").tickets.p19, undefined);
  assert.throws(() => applyGameAction(state, "p0", { type: "claim" }, stableRandom));
});

test("Ma sói keeps roles private and prevents dead players from acting", () => {
  const players = ["a", "b", "c", "d", "e"];
  const state = createGameState("masoi", players, stableRandom);
  const wolf = players.find((player) => state.roles[player] === "wolf");
  const seer = players.find((player) => state.roles[player] === "seer");
  assert.ok(wolf);
  assert.ok(seer);
  assert.equal(publicGameState(state, "a").roles, undefined);
  assert.equal(publicGameState(state, seer).role, "seer");
  assert.throws(() => applyGameAction(state, wolf, { type: "kill", target: wolf }, stableRandom));
  const target = players.find((player) => state.roles[player] !== "wolf");
  applyGameAction(state, wolf, { type: "kill", target }, stableRandom);
  applyGameAction(state, players[0], { type: "resolveNight" }, stableRandom);
  assert.equal(state.alive[target], false);
  assert.throws(() => applyGameAction(state, target, { type: "vote", target: wolf }, stableRandom));
});

test("Ma sói advances phases when the original host is eliminated", () => {
  const players = ["a", "b", "c", "d", "e"];
  const night = createGameState("masoi", players, stableRandom);
  night.alive.a = false;
  assert.doesNotThrow(() => applyGameAction(night, "b", { type: "resolveNight" }, stableRandom));

  const day = createGameState("masoi", players, stableRandom);
  day.phase = "day";
  day.alive.a = false;
  assert.doesNotThrow(() => applyGameAction(day, "b", { type: "resolveVote" }, stableRandom));
});
