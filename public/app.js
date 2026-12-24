const games = [
  { id: "tienlen", name: "Tiến lên miền Nam", desc: "Bốn tay bài, một cuộc so tài thân tình.", players: "4 người", rooms: "Phòng đang chờ", symbol: "♠ ♥", art: "tienlen", live: false },
  { id: "xidach", name: "Xì dách", desc: "Rút thêm hay dừng lại? Cân nhắc từng lá.", players: "2–15 người", rooms: "Bàn mở", symbol: "21", art: "xidach", live: false },
  { id: "baucua", name: "Bầu cua", desc: "Đoán linh vật, chờ ba viên xúc xắc.", players: "2–10 người", rooms: "Phòng đang chờ", symbol: "BẦU · CUA", art: "baucua", live: false },
  { id: "loto", name: "Lô tô", desc: "Mỗi con số được gọi, thêm một hồi hộp.", players: "2–20 người", rooms: "Hội đang vui", symbol: "68", art: "loto", live: false },
  { id: "masoi", name: "Ma sói", desc: "Đêm xuống, ai đang giấu thân phận?", players: "5–16 người", rooms: "Phòng đang chờ", symbol: "☾", art: "masoi", live: false },
  { id: "kienphi", name: "Tài Xỉu Kiên – Phi", desc: "Phiên toàn máy chủ · mở vòng mỗi 30 giây.", players: "Đang trực tuyến", rooms: "Không cần phòng", symbol: "KIÊN / PHI", art: "kienphi", live: true },
];

const $ = (selector) => document.querySelector(selector);
const gameList = $("#game-list");
let state = null;
let selectedRoomGame = null;
let currentRoom = null;
let roomEvents = null;
let selectedCards = new Set();
let selectedSide = null;
let selectedAmount = "100000";
let lastResultRound = null;
let serverClockOffset = 0;
let toastTimer;

const money = (value) => {
  try { return new Intl.NumberFormat("vi-VN").format(BigInt(value)); } catch { return "0"; }
};

function renderGames() {
  gameList.innerHTML = games.map((game, index) => `
    <article class="game-row">
      <div class="game-art art-${game.art}" aria-hidden="true"><span class="art-glyph">${game.symbol}</span></div>
      <div class="game-copy">
        <div class="game-titleline"><h3>${game.name}</h3>${game.live ? '<span class="tag-live">ĐANG MỞ</span>' : '<span class="tag-soon">LUẬT CƠ BẢN</span>'}</div>
        <p>${game.desc}</p>
      </div>
      <div class="game-stats"><strong>${game.players}</strong><span>${index === 5 && state ? `${state.online + state.bots} người trong sảnh` : game.rooms}</span></div>
      <button class="game-action" ${game.live ? 'data-enter-game' : `data-room-game="${game.id}"`}>${game.live ? "Vào bàn ↗" : "Phòng chơi ↗"}</button>
    </article>
  `).join("");
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2700);
}

function renderAvatars() {
  const avatars = $("#online-avatars");
  if (!state) return;
  const humanCount = Math.max(1, Math.min(state.online, 4));
  const human = Array.from({ length: humanCount }, (_, i) => `<span class="avatar" title="Người chơi"> ${i === 0 ? "K" : ["M", "A", "T"][i - 1]} </span>`);
  const botCount = Math.min(state.bots, 5);
  const machine = Array.from({ length: botCount }, (_, i) => `<span class="avatar avatar-bot" title="BOT · ${escapeHtml(["Linh Chi", "Minh Khang", "Bảo Ngọc", "Gia Huy", "Thảo My"][i])}">B</span>`);
  avatars.innerHTML = [...human, ...machine, state.bots > botCount ? `<span class="avatar avatar-bot" title="${state.bots - botCount} BOT khác">+${state.bots - botCount}</span>` : ""].join("");
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function renderCrowd(selector, side) {
  const container = $(selector);
  const bets = (state?.bets ?? []).filter((bet) => bet.side === side).slice(0, 5);
  container.innerHTML = bets.map((bet) => `<div class="crowd-player"><span class="avatar ${bet.isBot ? "avatar-bot" : ""}">${escapeHtml(bet.short)}</span><span>${escapeHtml(bet.name)}</span>${bet.isBot ? '<span class="bot-label">BOT</span>' : ""}<strong>${money(bet.amount)}Đ</strong></div>`).join("");
  if (!bets.length) container.innerHTML = '<div class="crowd-player"><span style="color:#817463">Chưa có điểm tham gia</span></div>';
}

function renderHistory() {
  $("#history-list").innerHTML = (state?.history ?? []).slice(0, 8).map((entry) => {
    const label = entry.outcome === "triple" ? "3" : entry.outcome === "kien" ? "K" : "P";
    return `<span class="history-token ${entry.outcome}" title="Vòng ${entry.round} · ${entry.dice.join("–")}">${label}</span>`;
  }).join("");
  const previous = state?.previousResult;
  $("#last-result").textContent = previous ? `VÒNG ${previous.round} · ${previous.dice.join("–")} · ${previous.outcome === "triple" ? "BỘ BA" : previous.outcome === "kien" ? "KIÊN" : "PHI"}` : "VÒNG TRƯỚC · —";
}

function renderState(next) {
  const priorRound = state?.round;
  if (Number.isFinite(next.serverTime)) serverClockOffset = Date.now() - next.serverTime;
  state = { ...state, ...next };
  if (state.balance != null) {
    $("#balance").textContent = `${money(state.balance)}Đ`;
    $("#game-balance").textContent = `${money(state.balance)}Đ`;
    $("#player-name").textContent = state.name;
    $("#account-label").textContent = state.isAuthenticated ? "TÀI KHOẢN" : "KHÁCH";
    $("#profile-balance").textContent = `${money(state.balance)}Đ`;
    $("#auth-title").textContent = state.isAuthenticated ? "Tài khoản của bạn." : "Lưu lại cuộc vui.";
    $("#auth-tabs").classList.toggle("hidden", Boolean(state.isAuthenticated));
    $("#login-form").classList.add("hidden");
    $("#register-form").classList.add("hidden");
    $("#auth-profile").classList.toggle("hidden", !state.isAuthenticated);
  }
  $("#online-count").textContent = money(state.online + state.bots);
  $("#online-count-game").textContent = money(state.online + state.bots);
  $("#round-number").textContent = String(state.round).padStart(5, "0");
  $("#kien-pool").innerHTML = `${money(state.totals.kien)} <small>Đ</small>`;
  $("#phi-pool").innerHTML = `${money(state.totals.phi)} <small>Đ</small>`;
  const total = BigInt(state.totals.kien) + BigInt(state.totals.phi);
  const kienPercent = total === 0n ? 50 : Number((BigInt(state.totals.kien) * 100n) / total);
  $("#kien-meter").style.width = `${kienPercent}%`;
  $("#phi-meter").style.width = `${100 - kienPercent}%`;
  $("#phase-label").textContent = state.phase === "open" ? "VÒNG ĐANG MỞ" : "NGHỈ VÒNG · ĐANG MỞ CHÉN";
  $(".status-dot").style.background = state.phase === "open" ? "#8fc997" : "#dfb375";
  $("#countdown-caption").textContent = state.phase === "open" ? "GIÂY CÒN LẠI ĐỂ CHỌN" : "GIÂY TỚI VÒNG MỚI";
  $("#place-bet").disabled = !selectedSide || state.phase !== "open";
  $("#place-bet").textContent = !selectedSide ? "Chọn cửa để tiếp tục ↗" : state.phase !== "open" ? "Vòng đang khóa" : `Chọn ${selectedSide === "kien" ? "KIÊN" : "PHI"} · ${money(selectedAmount)}Đ ↗`;
  renderCrowd("#kien-players", "kien");
  renderCrowd("#phi-players", "phi");
  renderHistory();
  renderAvatars();
  renderGames();

  if (state.previousResult && state.previousResult.round !== lastResultRound) {
    lastResultRound = state.previousResult.round;
    animateResult(state.previousResult);
  }
  if (priorRound != null && priorRound !== state.round) {
    selectedSide = null;
    document.querySelectorAll(".pick-side").forEach((button) => button.classList.remove("selected"));
  }
}

function animateResult(result) {
  const cup = $("#dice-cup");
  const tray = $("#dice-tray");
  const ribbon = $("#result-ribbon");
  cup.classList.remove("open", "shake");
  tray.classList.add("hidden");
  ribbon.classList.add("hidden");
  if (state.phase === "open") return;
  cup.classList.add("shake");
  setTimeout(() => {
    cup.classList.remove("shake");
    cup.classList.add("open");
    tray.classList.remove("hidden");
    result.dice.forEach((value, index) => { $(`#die-${["one", "two", "three"][index]}`).dataset.value = String(value); });
    setTimeout(() => {
      const outcomeLabel = result.outcome === "triple" ? "BỘ BA · HOÀN ĐIỂM" : result.outcome === "kien" ? "KIÊN · TÀI" : "PHI · XỈU";
      ribbon.textContent = `${outcomeLabel}  ·  ${result.total} ĐIỂM`;
      ribbon.classList.remove("hidden");
    }, 650);
  }, 450);
}

function updateCountdown() {
  if (!state) return;
  const remaining = Math.max(0, Math.ceil((state.endsAt - (Date.now() - serverClockOffset)) / 1000));
  $("#countdown").textContent = String(remaining).padStart(2, "0");
}

async function fetchState() {
  const response = await fetch("/api/state", { credentials: "same-origin" });
  if (!response.ok) throw new Error("Không thể kết nối máy chủ.");
  renderState(await response.json());
}

function selectSide(side) {
  if (state?.phase !== "open") {
    showToast("Vòng đã khóa. Chờ vòng tiếp theo nhé.");
    return;
  }
  selectedSide = side;
  document.querySelectorAll(".pick-side").forEach((button) => button.classList.toggle("selected", button.dataset.side === side));
  renderState(state);
}

async function placeBet() {
  const amountInput = $("#custom-amount");
  const amount = amountInput.value.replace(/[,. ]/g, "") || selectedAmount;
  const button = $("#place-bet");
  button.disabled = true;
  try {
    const response = await fetch("/api/bet", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ side: selectedSide, amount, requestId: crypto.randomUUID() }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Không thể tham gia vòng này.");
    renderState(data);
    amountInput.value = "";
    showToast(`Đã chọn ${selectedSide === "kien" ? "KIÊN" : "PHI"} với ${money(amount)}Đ điểm ảo.`);
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = !selectedSide || state?.phase !== "open";
  }
}

function enterGame() {
  $("#lobby-view").classList.add("hidden");
  $("#game-view").classList.remove("hidden");
  document.body.style.overflow = "hidden";
  window.scrollTo(0, 0);
  if (state?.previousResult && state.phase !== "open") animateResult(state.previousResult);
}

function exitGame() {
  $("#game-view").classList.add("hidden");
  $("#lobby-view").classList.remove("hidden");
  document.body.style.overflow = "";
}

function setAuthTab(tab) {
  document.querySelectorAll(".auth-tab").forEach((button) => button.classList.toggle("active", button.dataset.authTab === tab));
  $("#login-form").classList.toggle("hidden", tab !== "login");
  $("#register-form").classList.toggle("hidden", tab !== "register");
  $("#login-error").textContent = "";
  $("#register-error").textContent = "";
}

function openRooms(game) {
  selectedRoomGame = game;
  const gameInfo = games.find((entry) => entry.id === game);
  $("#rooms-title").textContent = `Bàn ${gameInfo?.name ?? "trò chơi"}.`;
  $("#rooms-description").textContent = "Tạo phòng hoặc tham gia phòng công khai đang chờ.";
  $("#rooms-error").textContent = "";
  $("#rooms-list").innerHTML = '<div class="transaction-empty">Đang tải phòng…</div>';
  $("#rooms-dialog").showModal();
  loadRooms();
}

async function loadRooms() {
  try {
    const response = await fetch(`/api/rooms?game=${encodeURIComponent(selectedRoomGame)}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Không tải được danh sách phòng.");
    $("#rooms-list").innerHTML = data.rooms.length ? data.rooms.map((room) => `
      <div class="room-list-row">
        <span><strong class="room-list-title">${escapeHtml(room.title)}</strong><small class="room-list-info">${escapeHtml(room.host_name)} · ${room.player_count}/${room.maxPlayers} người · đang chờ</small></span>
        <span class="room-code-chip">${escapeHtml(room.code)}</span>
        <button class="room-join-button" data-join-room="${escapeHtml(room.code)}">Tham gia</button>
      </div>`).join("") : '<div class="transaction-empty">Chưa có phòng công khai. Bạn có thể tạo bàn mới.</div>';
  } catch (error) {
    $("#rooms-list").innerHTML = `<div class="transaction-empty">${escapeHtml(error.message)}</div>`;
  }
}

async function createRoom(event) {
  event.preventDefault();
  const formElement = event.target;
  const submit = formElement.querySelector('[type="submit"]');
  const form = new FormData(formElement);
  submit.disabled = true;
  $("#rooms-error").textContent = "";
  try {
    const response = await fetch("/api/rooms", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game: selectedRoomGame, title: form.get("title"), visibility: form.get("visibility") }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Không tạo được phòng.");
    formElement.reset();
    $("#rooms-dialog").close();
    await enterRoom(data.room.code);
  } catch (error) {
    $("#rooms-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

async function enterRoom(code) {
  try {
    let response = await fetch(`/api/rooms/${encodeURIComponent(code)}/join`, {
      method: "POST", credentials: "same-origin",
      headers: { "Content-Type": "application/json" }, body: "{}",
    });
    let data = await response.json();
    if (!response.ok) throw new Error(data.error || "Không tham gia được phòng.");
    currentRoom = data.room;
    if (data.playerId) state.playerId = data.playerId;
    selectedCards.clear();
    $("#room-dialog").showModal();
    renderRoom(currentRoom);
    roomEvents?.close();
    roomEvents = new EventSource(`/api/rooms/${encodeURIComponent(code)}/events`);
    roomEvents.addEventListener("room", (event) => {
      try {
        currentRoom = JSON.parse(event.data);
        renderRoom(currentRoom);
      } catch {
        showToast("Dữ liệu phòng chưa hợp lệ.");
      }
    });
    roomEvents.onerror = () => {
      const status = $("#room-status");
      if (status && currentRoom) status.textContent = `${currentRoom.status === "waiting" ? "Phòng chờ" : "Ván đang chơi"} · đang kết nối lại`;
    };
  } catch (error) {
    showToast(error.message);
  }
}

function roomMemberName(id) {
  return currentRoom?.players.find((player) => player.id === id)?.name ?? "Người chơi";
}

function renderRoom(room) {
  const gameInfo = games.find((game) => game.id === room.game);
  $("#room-code").textContent = room.code;
  $("#room-title").textContent = room.title;
  const statusText = room.status === "waiting" ? "ĐANG CHỜ" : room.status === "playing" ? "ĐANG TRONG VÁN" : "ĐÃ KẾT THÚC";
  $("#room-status").textContent = `${gameInfo?.name ?? room.game} · ${room.players.length}/${room.limits.max} người · ${statusText}`;
  $("#room-members").innerHTML = room.players.map((member) => `
    <div class="room-member">
      <span class="avatar">${escapeHtml(member.short)}</span>
      <span class="room-member-meta"><strong>${escapeHtml(member.name)}</strong><small>${member.id === room.hostId ? "HOST" : member.ready ? "SẴN SÀNG" : "ĐANG CHỜ"}${member.isBot ? " · BOT" : ""}</small></span>
    </div>`).join("") + Array.from({ length: Math.max(0, room.limits.min - room.players.length) }, () => '<div class="room-member"><span class="avatar">·</span><span class="room-member-meta"><strong>Ghế trống</strong><small>ĐANG CHỜ NGƯỜI CHƠI</small></span></div>').join("");
  const own = room.players.find((member) => member.id === state?.playerId);
  const isSpectator = !own && room.spectators?.some((spectator) => spectator.id === state?.playerId);
  const controls = [];
  if (room.status === "waiting") {
    if (room.hostId !== state?.playerId) controls.push(`<button data-room-ready="${own?.ready ? "false" : "true"}">${own?.ready ? "Bỏ sẵn sàng" : "Sẵn sàng"}</button>`);
    if (room.hostId === state?.playerId) {
      const canStart = room.players.length >= room.limits.min && room.players.every((member) => member.ready);
      controls.push(`<button data-room-start ${canStart ? "" : "disabled"}>Bắt đầu ván</button>`);
      controls.push('<button data-room-add-bot>Thêm BOT</button>');
    }
    if (own) controls.push('<button class="room-leave" data-room-leave>Rời phòng</button>');
  } else if (room.status === "playing" && !own && !isSpectator) {
    controls.push('<button data-room-spectate>Xem với tư cách khán giả</button>');
  } else if (isSpectator) {
    controls.push('<button class="room-leave" data-room-spectate>Đang xem · xem lại</button>');
  }
  $("#room-controls").innerHTML = controls.join("");
  $("#room-chat-list").innerHTML = (room.chat ?? []).map((message) => `
    <div class="room-chat-message ${message.isBot ? "bot-message" : ""}">
      <strong>${escapeHtml(message.name)}</strong><span>${escapeHtml(message.message)}</span>
    </div>`).join("");
  const chatList = $("#room-chat-list");
  chatList.scrollTop = chatList.scrollHeight;
  $("#room-game-ui").classList.toggle("hidden", room.status === "waiting");
  if (room.gameState) renderRoomGame(room);
}

function cardText(card) {
  const suits = { S: "♠", C: "♣", D: "♦", H: "♥" };
  return `${card.rank}${suits[card.suit]}`;
}

function roomGameAction(action) {
  if (!currentRoom) return;
  fetch(`/api/rooms/${encodeURIComponent(currentRoom.code)}/action`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(action),
  }).then(async (response) => {
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Hành động không hợp lệ.");
    currentRoom = data.room;
    if (action.type === "play") selectedCards.clear();
    renderRoom(currentRoom);
  }).catch((error) => showToast(error.message));
}

async function roomCommand(operation, body = {}) {
  if (!currentRoom) return;
  try {
    const response = await fetch(`/api/rooms/${encodeURIComponent(currentRoom.code)}/${operation}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Không thể cập nhật phòng.");
    if (data.room) {
      currentRoom = data.room;
      renderRoom(currentRoom);
    }

    if (operation === "leave") $("#room-dialog").close();
  } catch (error) {
    showToast(error.message);
  }
}

async function addRoomBot() {
  if (!currentRoom) return;
  try {
    const response = await fetch(`/api/rooms/${encodeURIComponent(currentRoom.code)}/bot`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Origin: location.origin },
      body: "{}",
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Không lấy được danh sách BOT.");
    const available = data.bots.find((bot) => !currentRoom.players.some((member) => member.id === bot.id));
    if (!available) {
      showToast("Phòng đã dùng hết BOT có sẵn.");
      return;
    }
    const added = await fetch(`/api/rooms/${encodeURIComponent(currentRoom.code)}/bot`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Origin: location.origin },
      body: JSON.stringify({ botId: available.id }),
    });
    const addedData = await added.json();
    if (!added.ok) throw new Error(addedData.error || "Không thêm được BOT.");
    currentRoom = addedData.room;
    renderRoom(currentRoom);
  } catch (error) {
    showToast(error.message);
  }
}

function renderRoomGame(room) {
  const game = room.gameState;
  const userId = state?.playerId;
  const host = userId === room.hostId;
  const container = $("#room-game-ui");
  const actionButton = (type, label, attrs = "") => `<button class="game-action-button" data-game-action="${type}" ${attrs}>${label}</button>`;
  let content = `<div class="room-game-heading"><span>${escapeHtml(game.phase.toUpperCase())}</span><span>${game.winner ? `KẾT THÚC · ${escapeHtml(roomMemberName(game.winner))}` : "TRẠNG THÁI DO MÁY CHỦ XÁC NHẬN"}</span></div>`;
  if (game.game === "tienlen") {
    const hand = game.hands[userId];
    content += `<p class="game-panel-line">${game.currentPlayer === userId ? "Lượt của bạn" : `Đến lượt ${escapeHtml(roomMemberName(game.currentPlayer))}`} · Bài trên bàn: ${game.trick ? escapeHtml(roomMemberName(game.trick.playerId)) : "chưa có"}</p>`;
    content += `<div class="game-hand">${Array.isArray(hand) ? hand.map((card, index) => `<button class="playing-card ${"HD".includes(card.suit) ? "red-suit" : ""} ${selectedCards.has(index) ? "selected" : ""}" data-card="${index}">${cardText(card)}</button>`).join("") : "Bài riêng"}</div>`;
    if (game.currentPlayer === userId && game.phase !== "finished") {
      content += `<div class="game-options">${actionButton("play", `Đánh ${selectedCards.size || ""}`, selectedCards.size ? "" : "disabled")}${game.trick ? actionButton("pass", "Bỏ lượt") : ""}</div>`;
    }
  } else if (game.game === "xidach") {
    const hand = game.hands[userId];
    content += `<p class="game-panel-line">Bài của bạn: ${Array.isArray(hand) ? `${hand.map(cardText).join(" · ")} · ${game.scores?.[userId] ?? ""} điểm` : "đang chia bài"}${game.phase === "finished" ? ` · ${game.outcomes[userId]}` : ""}</p>`;
    content += game.players.map((id) => `<span class="loto-cell">${escapeHtml(roomMemberName(id))}<br>${Array.isArray(game.hands[id]) ? (game.phase === "finished" ? game.scores[id] : game.hands[id].length) : game.hands[id].count}</span>`).join("");
    if (game.phase === "playing" && !game.stood.includes(userId)) content += `<div class="game-options">${actionButton("hit", "Rút bài")}${actionButton("stand", "Dừng")}</div>`;
  } else if (game.game === "baucua") {
    const animals = ["bầu", "cua", "tôm", "cá", "gà", "nai"];
    content += `<p class="game-panel-line">${game.phase === "revealed" ? `Kết quả: ${game.dice.join(" · ")}` : "Mỗi người chọn một linh vật. Host mở kết quả."}</p>`;
    if (game.phase === "betting") content += `<div class="game-options">${animals.map((animal) => `<button class="game-option ${game.myPrediction === animal ? "selected" : ""}" data-predict="${animal}">${animal}</button>`).join("")}${host && game.predictionCount === room.players.length ? actionButton("roll", "Mở kết quả") : ""}</div>`;
    if (game.phase === "revealed" && host) content += `<div class="game-options">${actionButton("next", "Vòng tiếp theo")}</div>`;
  } else if (game.game === "loto") {
    const ticket = game.tickets[userId] ?? [];
    const flat = ticket.flat();
    content += `<p class="game-panel-line">Số vừa gọi: ${game.current ?? "—"} · Đã gọi ${game.called.length}/90</p>`;
    content += `<div class="loto-board">${flat.map((number) => `<span class="loto-cell ${game.called.includes(number) ? "called" : ""}">${number}</span>`).join("")}</div>`;
    content += `<p class="game-panel-line">Lịch sử: ${game.called.slice(-20).join(" · ")}</p>`;
    if (host && game.phase === "calling") content += actionButton("call", "Gọi số tiếp theo");
    if (game.phase === "calling") content += actionButton("claim", "Báo hoàn thành");
  } else if (game.game === "masoi") {
    const alive = game.players.filter((id) => game.alive[id]);
    const moderator = alive[0];
    content += `<p class="game-panel-line">Vai trò của bạn: <strong>${escapeHtml(game.role ?? "đang tải")}</strong> · Vòng ${game.round}${game.inspection !== undefined ? ` · Kết quả soi: ${game.inspection ? "có Sói" : "không phải Sói"}` : ""}</p>`;
    content += `<div class="room-members">${game.players.map((id) => `<span class="loto-cell">${escapeHtml(roomMemberName(id))}<br>${game.alive[id] ? "CÒN SỐNG" : "ĐÃ BỊ LOẠI"}</span>`).join("")}</div>`;
    if (game.phase === "night") {
      const roleActions = { wolf: ["kill", "Chọn mục tiêu"], seer: ["inspect", "Soi người chơi"], guard: ["protect", "Bảo vệ"], witch: ["poison", "Dùng độc"] };
      const roleAction = roleActions[game.role];
      if (roleAction) content += `<div class="game-options">${alive.filter((id) => id !== userId && (game.role !== "wolf" || !game.teammates?.includes(id))).map((id) => actionButton(`${roleAction[0]}:${id}`, `${roleAction[1]} · ${escapeHtml(roomMemberName(id))}`)).join("")}${game.role === "witch" ? actionButton("heal", "Dùng thuốc cứu", game.myPotions?.heal ? "" : "disabled") : ""}</div>`;
      if (userId === moderator) content += `<div class="game-options">${actionButton("resolveNight", "Kết thúc đêm")}</div>`;
    }
    if (game.phase === "day") {
      content += `<div class="game-options">${alive.filter((id) => id !== userId).map((id) => actionButton(`vote:${id}`, `Bỏ phiếu · ${escapeHtml(roomMemberName(id))}`)).join("")}${userId === moderator ? actionButton("resolveVote", "Chốt biểu quyết") : ""}</div>`;
    }
  }
  container.innerHTML = content;
}

async function submitAuth(form, mode) {
  const submit = form.querySelector('[type="submit"]');
  const errorNode = $(`#${mode}-error`);
  const fields = new FormData(form);
  const username = fields.get("username");
  const password = fields.get("password");
  if (mode === "register" && password !== fields.get("confirmPassword")) {
    errorNode.textContent = "Mật khẩu nhập lại chưa khớp.";
    return;
  }
  submit.disabled = true;
  errorNode.textContent = "";
  try {
    const response = await fetch(`/api/auth/${mode}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Không thể hoàn tất yêu cầu.");
    renderState(data);
    form.reset();
    $("#auth-dialog").close();
    showToast(mode === "register" ? "Tài khoản đã được tạo. Điểm chào mừng của bạn được giữ nguyên." : "Đăng nhập thành công.");
  } catch (error) {
    errorNode.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

async function openHistory() {
  const dialog = $("#history-dialog");
  const list = $("#transaction-list");
  list.innerHTML = '<div class="transaction-empty">Đang tải lịch sử…</div>';
  dialog.showModal();
  try {
    const response = await fetch("/api/transactions", { credentials: "same-origin" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Không tải được lịch sử.");
    if (!data.transactions.length) {
      list.innerHTML = '<div class="transaction-empty">Chưa có giao dịch nào.</div>';
      return;
    }
    list.innerHTML = data.transactions.map((transaction) => {
      const delta = BigInt(transaction.delta);
      const formattedDelta = `${delta > 0n ? "+" : ""}${money(delta)}Đ`;
      const date = new Date(transaction.at).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" });
      return `<article class="transaction-row"><span class="transaction-reason">${escapeHtml(transaction.reason)}</span><span class="transaction-delta ${delta < 0n ? "negative" : ""}">${formattedDelta}</span><span class="transaction-date">${escapeHtml(date)}${transaction.round ? ` · Vòng ${transaction.round}` : ""}</span><span class="transaction-balance">Số dư sau giao dịch: ${money(transaction.balanceAfter)}Đ</span></article>`;
    }).join("");
  } catch (error) {
    list.innerHTML = `<div class="transaction-empty">${escapeHtml(error.message)}</div>`;
  }
}

renderGames();
fetchState().catch(() => showToast("Không kết nối được máy chủ. Vui lòng tải lại trang."));
const events = new EventSource("/api/events");
events.addEventListener("state", (event) => {
  try {
    const incoming = JSON.parse(event.data);
    renderState({ ...incoming, balance: state?.balance, name: state?.name });
  } catch {
    showToast("Dữ liệu phiên chưa hợp lệ.");
  }
});
events.onerror = () => {
  $("#phase-label").textContent = "ĐANG KẾT NỐI LẠI";
};
setInterval(updateCountdown, 250);

document.addEventListener("click", (event) => {
  const target = event.target.closest("button");
  if (!target) return;
  if (target.hasAttribute("data-enter-game")) enterGame();
  if (target.dataset.roomGame) openRooms(target.dataset.roomGame);
  if (target.dataset.joinRoom) enterRoom(target.dataset.joinRoom);
  if (target.dataset.roomReady) roomCommand("ready", { ready: target.dataset.roomReady === "true" });
  if (target.hasAttribute("data-room-start")) roomCommand("start");
  if (target.hasAttribute("data-room-leave")) roomCommand("leave");
  if (target.hasAttribute("data-room-add-bot")) addRoomBot();
  if (target.hasAttribute("data-room-spectate")) roomCommand("spectate");
  if (target.dataset.card !== undefined) {
    const index = Number(target.dataset.card);
    if (selectedCards.has(index)) selectedCards.delete(index);
    else selectedCards.add(index);
    if (currentRoom) renderRoom(currentRoom);
  }
  if (target.dataset.predict) roomGameAction({ type: "predict", animal: target.dataset.predict });
  if (target.dataset.gameAction) {
    const [type, targetId] = target.dataset.gameAction.split(":");
    if (type === "play") {
      const hand = currentRoom?.gameState?.hands?.[state?.playerId];
      if (Array.isArray(hand)) roomGameAction({ type, cards: [...selectedCards].map((index) => hand[index]).filter(Boolean) });
    } else if (targetId) {
      roomGameAction({ type, target: targetId });
    } else {
      roomGameAction({ type });
    }
  }
  if (target.dataset.side) selectSide(target.dataset.side);
  if (target.dataset.amount) {
    selectedAmount = target.dataset.amount;
    $("#custom-amount").value = "";
    document.querySelectorAll(".amount-chip").forEach((chip) => chip.classList.toggle("active", chip === target));
    if (selectedSide) renderState(state);
  }
  if (target.id === "place-bet") placeBet();
  if (target.id === "back-to-lobby") exitGame();
  if (target.id === "account-open") {
    if (state?.isAuthenticated) {
      $("#auth-profile").classList.remove("hidden");
      $("#auth-tabs").classList.add("hidden");
    } else {
      setAuthTab("login");
    }
    $("#auth-dialog").showModal();
  }
  if (target.id === "auth-close") $("#auth-dialog").close();
  if (target.id === "history-close") $("#history-dialog").close();
  if (target.id === "rooms-close") $("#rooms-dialog").close();
  if (target.id === "room-close") $("#room-dialog").close();
  if (target.dataset.authTab) setAuthTab(target.dataset.authTab);
  if (target.id === "logout-button") {
    fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Không thể đăng xuất.");
      renderState(data);
      $("#auth-dialog").close();
      showToast("Đã đăng xuất.");
    }).catch((error) => showToast(error.message));
  }
  if (target.hasAttribute("data-scroll-games")) $("#games").scrollIntoView({ behavior: "smooth" });
  if (target.dataset.toast) showToast(target.dataset.toast);
  if (target.dataset.view === "history") openHistory();
  if (target.dataset.view === "friends") showToast("Tính năng bạn bè sẽ có sau khi hoàn thiện hệ thống phòng và lời mời.");
});

document.addEventListener("submit", (event) => {
  if (event.target.id === "login-form" || event.target.id === "register-form") {
    event.preventDefault();
    submitAuth(event.target, event.target.id === "login-form" ? "login" : "register");
  }
  if (event.target.id === "room-create-form") createRoom(event);
  if (event.target.id === "room-code-form") {
    event.preventDefault();
    const code = new FormData(event.target).get("code");
    enterRoom(String(code).toUpperCase());
  }
  if (event.target.id === "room-chat-form") {
    event.preventDefault();
    if (!currentRoom) return;
    const form = new FormData(event.target);
    const message = form.get("message");
    fetch(`/api/rooms/${encodeURIComponent(currentRoom.code)}/chat`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message }),
    }).then(async (response) => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Không gửi được tin nhắn.");
      currentRoom = data.room;
      event.target.reset();
      renderRoom(currentRoom);
    }).catch((error) => showToast(error.message));
  }
});

$("#room-dialog").addEventListener("close", () => {
  roomEvents?.close();
  roomEvents = null;
});

$("#custom-amount").addEventListener("input", () => {
  selectedAmount = $("#custom-amount").value.replace(/[,. ]/g, "") || "100000";
  if (selectedSide) renderState(state);
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) fetchState().catch(() => {});
});
