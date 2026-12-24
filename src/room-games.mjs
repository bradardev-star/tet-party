import { randomInt } from "node:crypto";

export const ROOM_GAMES = Object.freeze({
  tienlen: { label: "Tiến lên miền Nam", min: 4, max: 4 },
  xidach: { label: "Xì dách", min: 2, max: 15 },
  baucua: { label: "Bầu cua", min: 2, max: 10 },
  loto: { label: "Lô tô", min: 2, max: 20 },
  masoi: { label: "Ma sói", min: 5, max: 16 },
});

const SUITS = ["S", "C", "D", "H"];
const RANKS = ["3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K", "A", "2"];
const ANIMALS = ["bầu", "cua", "tôm", "cá", "gà", "nai"];
const ROLE_SETS = {
  5: { wolf: 1, seer: 1, guard: 0, witch: 0 },
  6: { wolf: 2, seer: 1, guard: 0, witch: 0 },
  7: { wolf: 2, seer: 1, guard: 1, witch: 0 },
  8: { wolf: 2, seer: 1, guard: 1, witch: 1 },
  9: { wolf: 2, seer: 1, guard: 1, witch: 1 },
  10: { wolf: 3, seer: 1, guard: 1, witch: 1 },
  11: { wolf: 3, seer: 1, guard: 1, witch: 1 },
  12: { wolf: 3, seer: 1, guard: 1, witch: 1 },
  13: { wolf: 4, seer: 1, guard: 1, witch: 1 },
  14: { wolf: 4, seer: 1, guard: 1, witch: 1 },
  15: { wolf: 4, seer: 1, guard: 1, witch: 1 },
  16: { wolf: 5, seer: 1, guard: 1, witch: 1 },
};

function shuffle(input, integer = randomInt) {
  const values = [...input];
  for (let index = values.length - 1; index > 0; index -= 1) {
    const other = integer(index + 1);
    [values[index], values[other]] = [values[other], values[index]];
  }
  return values;
}

function makeDeck() {
  return SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit })));
}

function rankValue(rank) {
  return RANKS.indexOf(rank);
}

function classifyPlay(cards) {
  if (!Array.isArray(cards) || !cards.length || cards.length > 13) return null;
  const counts = new Map();
  const values = [];
  for (const card of cards) {
    if (!card || !RANKS.includes(card.rank) || !SUITS.includes(card.suit)) return null;
    counts.set(card.rank, (counts.get(card.rank) ?? 0) + 1);
    values.push(rankValue(card.rank));
  }
  const sorted = [...values].sort((a, b) => a - b);
  if (cards.length === 1) return { kind: "single", count: 1, high: sorted[0] };
  if (cards.length === 2 && counts.size === 1) return { kind: "pair", count: 2, high: sorted[0] };
  if (cards.length === 3 && counts.size === 1) return { kind: "triple", count: 3, high: sorted[0] };
  if (cards.length === 4 && counts.size === 1) return { kind: "quad", count: 4, high: sorted[0] };
  if (cards.length === 6 && [...counts.values()].every((count) => count === 2)) {
    const pairRanks = [...counts.keys()].map(rankValue).sort((a, b) => a - b);
    if (pairRanks.every((value, index) => index === 0 || value === pairRanks[index - 1] + 1)) {
      return { kind: "three-pairs", count: 6, high: pairRanks.at(-1) };
    }
  }
  if (cards.length >= 3 && counts.size === cards.length &&
      sorted.every((value, index) => index === 0 || value === sorted[index - 1] + 1)) {
    return { kind: "straight", count: cards.length, high: sorted.at(-1) };
  }
  return null;
}

function beatsPlay(candidate, previous) {
  if (!previous) return true;
  if (candidate.kind === "quad" && previous.kind === "single" && previous.high === rankValue("2")) return true;
  if (candidate.kind === "three-pairs" && previous.kind === "single" && previous.high === rankValue("2")) return true;
  if (candidate.kind === "quad" && previous.kind === "quad") return candidate.high > previous.high;
  if (candidate.kind !== previous.kind || candidate.count !== previous.count) return false;
  return candidate.high > previous.high;
}

function scoreBlackjack(cards) {
  let score = 0;
  let aces = 0;
  for (const card of cards) {
    if (card.rank === "A") {
      score += 11;
      aces += 1;
    } else if (["J", "Q", "K"].includes(card.rank)) {
      score += 10;
    } else {
      score += Number(card.rank);
    }
  }
  while (score > 21 && aces > 0) {
    score -= 10;
    aces -= 1;
  }
  return score;
}

function winCondition(state) {
  const alive = state.players.filter((playerId) => state.alive[playerId]);
  const wolves = alive.filter((playerId) => state.roles[playerId] === "wolf").length;
  const villagers = alive.length - wolves;
  if (wolves === 0) return "villagers";
  if (wolves >= villagers) return "wolves";
  return null;
}

export function createGameState(game, players, integer = randomInt) {
  if (!ROOM_GAMES[game]) throw new Error("Trò chơi không được hỗ trợ.");
  if (players.length < ROOM_GAMES[game].min || players.length > ROOM_GAMES[game].max) {
    throw new Error("Số người chơi chưa đúng giới hạn của trò chơi.");
  }

  if (game === "tienlen") {
    const deck = shuffle(makeDeck(), integer);
    const hands = Object.fromEntries(players.map((playerId, index) => [
      playerId,
      deck.slice(index * 13, (index + 1) * 13).sort((a, b) => rankValue(a.rank) - rankValue(b.rank) || SUITS.indexOf(a.suit) - SUITS.indexOf(b.suit)),
    ]));
    const startingPlayer = players.find((playerId) => hands[playerId].some((card) => card.rank === "3" && card.suit === "S")) ?? players[0];
    return { game, phase: "playing", players, hands, currentPlayer: startingPlayer, trick: null, passes: [], lastPlayer: null, winner: null };
  }

  if (game === "xidach") {
    const deck = shuffle(makeDeck(), integer);
    const hands = Object.fromEntries(players.map((playerId, index) => [playerId, [deck[index], deck[index + players.length]]]));
    return { game, phase: "playing", players, hands, stood: [], dealer: null, deck: deck.slice(players.length * 2), winner: null };
  }

  if (game === "baucua") {
    return { game, phase: "betting", players, predictions: {}, dice: null, result: null };
  }

  if (game === "loto") {
    const tickets = Object.fromEntries(players.map((playerId, index) => [
      playerId,
      Array.from({ length: 3 }, (_, row) => shuffle(Array.from({ length: 90 }, (_, number) => number + 1), integer)
        .slice(row * 5, row * 5 + 5).sort((a, b) => a - b)),
    ]));
    return { game, phase: "calling", players, tickets, called: [], current: null, winner: null };
  }

  const counts = ROLE_SETS[players.length];
  const roles = shuffle([
    ...Array(counts.wolf).fill("wolf"),
    ...Array(counts.seer).fill("seer"),
    ...Array(counts.guard).fill("guard"),
    ...Array(counts.witch).fill("witch"),
    ...Array(players.length - counts.wolf - counts.seer - counts.guard - counts.witch).fill("villager"),
  ], integer);
  const roleByPlayer = Object.fromEntries(players.map((playerId, index) => [playerId, roles[index]]));
  return {
    game,
    phase: "night",
    players,
    roles: roleByPlayer,
    alive: Object.fromEntries(players.map((playerId) => [playerId, true])),
    nightActions: {},
    votes: {},
    protectedLastNight: null,
    witchPotions: { heal: true, poison: true },
    round: 1,
    winner: null,
    log: [],
  };
}

export function publicGameState(state, viewerId) {
  if (state.game === "tienlen") {
    return { ...state, hands: Object.fromEntries(state.players.map((playerId) => [
      playerId,
      playerId === viewerId ? state.hands[playerId] : { count: state.hands[playerId].length },
    ])) };
  }
  if (state.game === "xidach" && state.phase !== "finished") {
    const { deck, ...publicState } = state;
    return {
      ...publicState,
      hands: Object.fromEntries(state.players.map((playerId) => [
        playerId,
        playerId === viewerId ? state.hands[playerId] : { count: state.hands[playerId].length },
      ])),
    };
  }
  if (state.game === "loto") {
    return { ...state, tickets: { [viewerId]: state.tickets[viewerId] } };
  }
  if (state.game === "masoi") {
    const { roles, nightActions, witchPotions, ...publicState } = state;
    return {
      ...publicState,
      role: roles[viewerId] ?? null,
      teammates: roles[viewerId] === "wolf" ? state.players.filter((id) => roles[id] === "wolf") : undefined,
      inspection: roles[viewerId] === "seer" ? nightActions[`inspect:${viewerId}`] : undefined,
      myPotions: roles[viewerId] === "witch" ? witchPotions : undefined,
    };
  }
  if (state.game === "baucua" && state.phase !== "revealed") {
    return {
      ...state,
      predictions: undefined,
      result: undefined,
      predictionCount: Object.keys(state.predictions).length,
      myPrediction: state.predictions[viewerId] ?? null,
    };
  }
  return state;
}

export function applyGameAction(state, playerId, action, integer = randomInt) {
  if (!state.players.includes(playerId)) throw new Error("Bạn không ở trong ván chơi.");
  if (state.winner) throw new Error("Ván chơi đã kết thúc.");

  if (state.game === "tienlen") {
    if (state.currentPlayer !== playerId) throw new Error("Chưa đến lượt của bạn.");
    if (action.type === "play") {
      if (!Array.isArray(action.cards) || action.cards.length < 1 || action.cards.length > 13) throw new Error("Bộ bài không hợp lệ.");
      const hand = state.hands[playerId];
      const indexes = action.cards.map((wanted) => hand.findIndex((card) => card.rank === wanted.rank && card.suit === wanted.suit));
      if (indexes.some((index) => index < 0) || new Set(indexes).size !== indexes.length) throw new Error("Bạn không có các lá bài đã chọn.");
      const cards = indexes.map((index) => hand[index]);
      const play = classifyPlay(cards);
      if (!play) throw new Error("Các lá bài không tạo thành tổ hợp hợp lệ.");
      if (!beatsPlay(play, state.trick?.play ?? null)) throw new Error("Tổ hợp này không chặn được bài trên bàn.");
      state.hands[playerId] = hand.filter((_, index) => !indexes.includes(index));
      state.trick = { playerId, play, cards };
      state.lastPlayer = playerId;
      state.passes = [];
      if (state.hands[playerId].length === 0) {
        state.winner = playerId;
        state.phase = "finished";
      } else {
        state.currentPlayer = state.players[(state.players.indexOf(playerId) + 1) % state.players.length];
      }
      return state;
    }
    if (action.type === "pass") {
      if (!state.trick || state.trick.playerId === playerId) throw new Error("Không thể bỏ lượt khi chưa có bài cần chặn.");
      if (state.passes.includes(playerId)) throw new Error("Bạn đã bỏ lượt ở lượt này.");
      state.passes.push(playerId);
      const others = state.players.filter((id) => id !== state.trick.playerId && state.hands[id].length > 0);
      if (others.every((id) => state.passes.includes(id))) {
        state.currentPlayer = state.trick.playerId;
        state.trick = null;
        state.passes = [];
      } else {
        state.currentPlayer = state.players[(state.players.indexOf(playerId) + 1) % state.players.length];
      }
      return state;
    }
    throw new Error("Hành động Tiến lên không hợp lệ.");
  }

  if (state.game === "xidach") {
    if (state.phase !== "playing" || state.stood.includes(playerId)) throw new Error("Bạn đã dừng hoặc ván đã kết thúc.");
    if (action.type === "hit") {
      if (!state.deck.length) throw new Error("Bộ bài đã hết.");
      state.hands[playerId].push(state.deck.pop());
      if (scoreBlackjack(state.hands[playerId]) >= 21) state.stood.push(playerId);
    } else if (action.type === "stand") {
      state.stood.push(playerId);
    } else {
      throw new Error("Hành động Xì dách không hợp lệ.");
    }
    if (state.players.every((id) => state.stood.includes(id))) {
      state.dealer = [state.deck.pop(), state.deck.pop()];
      while (scoreBlackjack(state.dealer) < 17 && state.deck.length) state.dealer.push(state.deck.pop());
      const dealerScore = scoreBlackjack(state.dealer);
      state.scores = Object.fromEntries(state.players.map((id) => [id, scoreBlackjack(state.hands[id])]));
      state.outcomes = Object.fromEntries(state.players.map((id) => {
        const score = state.scores[id];
        return [id, score > 21 ? "bust" : dealerScore > 21 || score > dealerScore ? "win" : score === dealerScore ? "push" : "lose"];
      }));
      state.phase = "finished";
    }
    return state;
  }

  if (state.game === "baucua") {
    if (action.type === "predict" && state.phase === "betting" && ANIMALS.includes(action.animal)) {
      state.predictions[playerId] = action.animal;
      return state;
    }
    if (action.type === "roll" && state.phase === "betting" && playerId === state.players[0]) {
      if (Object.keys(state.predictions).length < state.players.length) throw new Error("Chờ tất cả người chơi chọn linh vật.");
      state.dice = Array.from({ length: 3 }, () => ANIMALS[integer(ANIMALS.length)]);
      state.result = Object.fromEntries(state.players.map((id) => [id, state.dice.filter((animal) => animal === state.predictions[id]).length]));
      state.phase = "revealed";
      return state;
    }
    if (action.type === "next" && state.phase === "revealed" && playerId === state.players[0]) {
      state.phase = "betting";
      state.predictions = {};
      state.dice = null;
      state.result = null;
      return state;
    }
    throw new Error("Hành động Bầu cua không hợp lệ.");
  }

  if (state.game === "loto") {
    if (action.type === "call" && state.phase === "calling" && playerId === state.players[0]) {
      const available = Array.from({ length: 90 }, (_, index) => index + 1).filter((number) => !state.called.includes(number));
      if (!available.length) throw new Error("Đã gọi hết các số.");
      state.current = available[integer(available.length)];
      state.called.push(state.current);
      return state;
    }
    if (action.type === "claim" && state.phase === "calling") {
      const row = state.tickets[playerId].find((numbers) => numbers.every((number) => state.called.includes(number)));
      if (!row) throw new Error("Bảng số của bạn chưa hoàn thành hàng nào.");
      state.winner = playerId;
      state.winningRow = row;
      state.phase = "finished";
      return state;
    }
    throw new Error("Hành động Lô tô không hợp lệ.");
  }

  if (state.game === "masoi") {
    if (!state.alive[playerId]) throw new Error("Người chơi đã bị loại.");
    const moderator = state.players.find((id) => state.alive[id]);
    if (state.phase === "night") {
      if (playerId === moderator && action.type === "resolveNight") {
        const attacked = state.nightActions.kill;
        if (attacked && !state.nightActions.heal && state.nightActions.protect !== attacked) state.alive[attacked] = false;
        if (state.nightActions.poison) state.alive[state.nightActions.poison] = false;
        state.protectedLastNight = state.nightActions.protect ?? null;
        const winner = winCondition(state);
        state.winner = winner;
        state.phase = winner ? "finished" : "day";
        state.nightActions = {};
        state.log.push({ round: state.round, eliminated: state.players.filter((id) => !state.alive[id]) });
        return state;
      }
      const role = state.roles[playerId];
      if (role === "wolf" && action.type === "kill" && state.alive[action.target] && state.roles[action.target] !== "wolf") {
        state.nightActions.kill = action.target;
      } else if (role === "seer" && action.type === "inspect" && state.alive[action.target] && action.target !== playerId) {
        state.nightActions[`inspect:${playerId}`] = state.roles[action.target] === "wolf";
      } else if (role === "guard" && action.type === "protect" && state.alive[action.target] &&
        (action.target !== playerId || state.protectedLastNight !== playerId)) {
        state.nightActions.protect = action.target;
      } else if (role === "witch" && action.type === "heal" && state.witchPotions.heal) {
        state.nightActions.heal = true;
        state.witchPotions.heal = false;
      } else if (role === "witch" && action.type === "poison" && state.witchPotions.poison &&
        state.alive[action.target] && action.target !== playerId) {
        state.nightActions.poison = action.target;
        state.witchPotions.poison = false;
      } else if (role === "wolf" && action.type === "kill" && action.target === playerId) {
        throw new Error("Sói không thể chọn chính mình.");
      } else {
        throw new Error("Vai trò của bạn không thể thực hiện hành động này.");
      }
      return state;
    }
    if (state.phase === "day" && action.type === "vote" && state.alive[action.target] && action.target !== playerId) {
      state.votes[playerId] = action.target;
      return state;
    }
    if (state.phase === "day" && playerId === moderator && action.type === "resolveVote") {
      const counts = new Map();
      for (const [voter, target] of Object.entries(state.votes)) {
        if (state.alive[voter] && state.alive[target]) counts.set(target, (counts.get(target) ?? 0) + 1);
      }
      const maxVotes = Math.max(0, ...counts.values());
      const targets = [...counts].filter(([, votes]) => votes === maxVotes).map(([target]) => target);
      if (targets.length === 1 && maxVotes > 0) state.alive[targets[0]] = false;
      const winner = winCondition(state);
      state.winner = winner;
      state.phase = winner ? "finished" : "night";
      state.round += 1;
      state.votes = {};
      return state;
    }
    throw new Error("Hành động Ma sói không hợp lệ.");
  }

  throw new Error("Trò chơi không hỗ trợ.");
}

export const gameRules = Object.freeze({
  animals: ANIMALS,
  classifyTienLenPlay(cards) {
    return classifyPlay(cards);
  },
  scoreBlackjack,
});
