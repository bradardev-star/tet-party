import test from "node:test";
import assert from "node:assert/strict";
import { BET_MAX, BET_MIN, diceOutcome, parseBetAmount, settleBet } from "../src/game.mjs";

test("Kiên là tổng 11–17, Phi là 4–10 và bộ ba là kết quả riêng", () => {
  assert.equal(diceOutcome([4, 4, 3]), "kien");
  assert.equal(diceOutcome([2, 2, 2]), "triple");
  assert.equal(diceOutcome([1, 2, 3]), "phi");
  assert.throws(() => diceOutcome([1, 2, 7]), TypeError);
});

test("chỉ chấp nhận số điểm nguyên trong giới hạn", () => {
  assert.equal(parseBetAmount("1000"), BET_MIN);
  assert.equal(parseBetAmount(BET_MAX.toString()), BET_MAX);
  assert.equal(parseBetAmount("0999"), null);
  assert.equal(parseBetAmount("1000.5"), null);
  assert.equal(parseBetAmount((BET_MAX + 1n).toString()), null);
});

test("thắng trả lại điểm gốc cộng điểm ngang cược; bộ ba hoàn điểm", () => {
  assert.equal(settleBet("kien", 10_000n, "kien"), 20_000n);
  assert.equal(settleBet("phi", 10_000n, "kien"), 0n);
  assert.equal(settleBet("kien", 10_000n, "triple"), 10_000n);
});
