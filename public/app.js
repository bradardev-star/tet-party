const games = [
  { name: "Tiến lên miền Nam", desc: "Bốn tay bài, một cuộc so tài thân tình.", players: "4 người", rooms: "Phòng đang chờ", symbol: "♠ ♥", art: "tienlen", live: false },
  { name: "Xì dách", desc: "Rút thêm hay dừng lại? Cân nhắc từng lá.", players: "2–15 người", rooms: "Bàn mở", symbol: "21", art: "xidach", live: false },
  { name: "Bầu cua", desc: "Đoán linh vật, chờ ba viên xúc xắc.", players: "2–10 người", rooms: "Phòng đang chờ", symbol: "BẦU · CUA", art: "baucua", live: false },
  { name: "Lô tô", desc: "Mỗi con số được gọi, thêm một hồi hộp.", players: "2–20 người", rooms: "Hội đang vui", symbol: "68", art: "loto", live: false },
  { name: "Ma sói", desc: "Đêm xuống, ai đang giấu thân phận?", players: "5–16 người", rooms: "Phòng đang chờ", symbol: "☾", art: "masoi", live: false },
  { name: "Tài Xỉu Kiên – Phi", desc: "Phiên toàn máy chủ · mở vòng mỗi 30 giây.", players: "Đang trực tuyến", rooms: "Không cần phòng", symbol: "KIÊN / PHI", art: "kienphi", live: true },
];

const $ = (selector) => document.querySelector(selector);
const gameList = $("#game-list");
let state = null;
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
        <div class="game-titleline"><h3>${game.name}</h3>${game.live ? '<span class="tag-live">ĐANG MỞ</span>' : '<span class="tag-soon">SẮP RA MẮT</span>'}</div>
        <p>${game.desc}</p>
      </div>
      <div class="game-stats"><strong>${game.players}</strong><span>${index === 5 && state ? `${state.online + state.bots} người trong sảnh` : game.rooms}</span></div>
      <button class="game-action" ${game.live ? 'data-enter-game' : 'data-upcoming'}>${game.live ? "Vào bàn ↗" : "Xem game ↗"}</button>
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
  if (target.hasAttribute("data-upcoming")) showToast("Trò chơi này sẽ mở sau khi hoàn thiện luật và phòng multiplayer.");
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
});

$("#custom-amount").addEventListener("input", () => {
  selectedAmount = $("#custom-amount").value.replace(/[,. ]/g, "") || "100000";
  if (selectedSide) renderState(state);
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) fetchState().catch(() => {});
});
