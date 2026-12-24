export const BET_MIN = 1_000n;
export const BET_MAX = 100_000_000n;

export function diceOutcome(dice) {
  if (!Array.isArray(dice) || dice.length !== 3 || dice.some((die) => !Number.isInteger(die) || die < 1 || die > 6)) {
    throw new TypeError("Kết quả cần đúng ba viên xúc xắc hợp lệ.");
  }
  if (dice[0] === dice[1] && dice[1] === dice[2]) return "triple";
  return dice.reduce((sum, die) => sum + die, 0) >= 11 ? "kien" : "phi";
}

export function parseBetAmount(value) {
  if (typeof value !== "string" || !/^[1-9]\d{0,11}$/.test(value)) return null;
  const amount = BigInt(value);
  return amount >= BET_MIN && amount <= BET_MAX ? amount : null;
}

export function settleBet(side, amount, outcome) {
  if (outcome === "triple") return amount;
  return side === outcome ? amount * 2n : 0n;
}
