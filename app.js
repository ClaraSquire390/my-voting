const $ = (selector) => document.querySelector(selector);
const isAdminPage = location.pathname === "/admin";
let rooms = [];
let isAdmin = false;
let openRoom = null;
let selectedRound = 1;
let noticeTimeout;

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function notice(message, error = false) {
  const element = $("#notice");
  element.textContent = message;
  element.className = error ? "visible error" : "visible";
  clearTimeout(noticeTimeout);
  noticeTimeout = setTimeout(() => { element.className = ""; }, 4500);
}

async function request(path, data) {
  const response = await fetch(path, data === undefined ? { cache: "no-store" } : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Не удалось выполнить запрос.");
  return result;
}

async function refresh() {
  try {
    const data = await request("/api/rooms");
    rooms = data.rooms;
    isAdmin = data.admin;
    render();
  } catch (error) {
    notice(error.message || "Не удалось загрузить комнаты.", true);
  }
}

function render() {
  $("#room-count").textContent = rooms.length;
  $("#empty").hidden = rooms.length > 0;
  $("#admin-section").hidden = !isAdminPage;
  $("#login-form").hidden = isAdmin;
  $("#admin-panel").hidden = !isAdmin;
  $("#room-list").innerHTML = rooms.map((room, index) => {
    const opened = openRoom === room.id;
    const counts = room.counts[selectedRound - 1];
    const mine = room.mine[selectedRound - 1];
    const total = counts[0] + counts[1];
    const choices = room.names.map((name, i) => {
      const percent = total ? Math.round(counts[i] / total * 100) : 0;
      return `<button class="choice ${mine === i ? "chosen" : ""}" data-vote="${i}" ${mine !== null ? "disabled" : ""}>
        <span class="choice-avatar avatar-${i}">${escapeHtml(name.trim().charAt(0).toUpperCase())}</span>
        <span class="choice-name">${escapeHtml(name)}${mine === i ? '<small>Ваш голос ✓</small>' : ""}</span>
        <span class="choice-result"><b>${counts[i]}</b><small>${percent}%</small></span>
      </button>`;
    }).join("");
    return `<article class="room-card ${opened ? "expanded" : ""}">
      <div class="room-meta"><span>Комната ${String(rooms.length - index).padStart(2, "0")}</span><span>2 раунда</span></div>
      <h3>${escapeHtml(room.question)}</h3>
      <div class="versus"><span>${escapeHtml(room.names[0])}</span><i>и</i><span>${escapeHtml(room.names[1])}</span></div>
      ${opened ? `<div class="voting">
        <div class="rounds" aria-label="Выберите раунд">
          <button data-round="1" class="${selectedRound === 1 ? "active" : ""}">Раунд 1</button>
          <button data-round="2" class="${selectedRound === 2 ? "active" : ""}">Раунд 2</button>
        </div>
        <div class="vote-label">${mine === null ? "ВЫБЕРИТЕ УЧАСТНИКА" : "ВАШ ГОЛОС УЧТЁН"} <span>${total} ${pluralVotes(total)}</span></div>
        <div class="choices">${choices}</div>
        ${mine === null ? '<p class="vote-hint">Один голос в каждом раунде. Изменить выбор нельзя.</p>' : ""}
      </div>` : ""}
      <div class="card-actions"><button class="card-link" data-open="${room.id}">${opened ? "Закрыть" : "Перейти к голосованию"} <span>${opened ? "↑" : "↗"}</span></button>
      ${isAdminPage && isAdmin ? `<button class="delete-link" data-delete="${room.id}">Удалить</button>` : ""}</div>
    </article>`;
  }).join("");
}

function pluralVotes(count) {
  const n = count % 100;
  if (n >= 11 && n <= 14) return "голосов";
  if (n % 10 === 1) return "голос";
  if (n % 10 >= 2 && n % 10 <= 4) return "голоса";
  return "голосов";
}

$("#room-list").addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.open) {
    openRoom = openRoom === button.dataset.open ? null : button.dataset.open;
    selectedRound = 1;
    render();
  } else if (button.dataset.round) {
    selectedRound = Number(button.dataset.round);
    render();
  } else if (button.dataset.vote !== undefined) {
    button.disabled = true;
    try {
      await request("/api/vote", { room: openRoom, round: selectedRound, choice: Number(button.dataset.vote) });
      await refresh();
      notice("Ваш голос учтён.");
    } catch (error) {
      notice(error.message, true);
      await refresh();
    }
  } else if (button.dataset.delete) {
    if (!confirm("Удалить комнату и все её голоса?")) return;
    try {
      await request("/api/delete", { room: button.dataset.delete });
      if (openRoom === button.dataset.delete) openRoom = null;
      await refresh();
      notice("Комната удалена.");
    } catch (error) { notice(error.message, true); }
  }
});

$("#share").addEventListener("click", async () => {
  const url = new URL("/", location.href).href;
  try {
    if (navigator.share) await navigator.share({ title: "Голос — пространство дебатов", url });
    else if (navigator.clipboard) {
      await navigator.clipboard.writeText(url);
      notice("Ссылка скопирована.");
    } else {
      window.prompt("Скопируйте ссылку для участников:", url);
    }
  } catch (error) {
    if (error.name !== "AbortError") notice("Не удалось поделиться ссылкой. Скопируйте адрес главной страницы.", true);
  }
});

$("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await request("/api/login", { password: new FormData(event.currentTarget).get("password") });
    event.currentTarget.reset();
    await refresh();
    notice("Вы вошли как администратор.");
  } catch (error) { notice(error.message, true); }
});

$("#room-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  try {
    await request("/api/rooms", data);
    form.reset();
    await refresh();
    notice("Комната создана.");
  } catch (error) { notice(error.message, true); }
});

$("#reset-votes").addEventListener("click", async () => {
  if (!confirm("Сбросить все голоса во всех комнатах и обоих раундах? Это действие нельзя отменить.")) return;
  try {
    await request("/api/reset", {});
    await refresh();
    notice("Все голоса сброшены. Комнаты сохранены.");
  } catch (error) { notice(error.message, true); }
});
$("#logout").addEventListener("click", async () => {
  try {
    await request("/api/logout", {});
    await refresh();
    notice("Вы вышли из управления.");
  } catch (error) { notice(error.message, true); }
});

let duration = 300;
let remaining = duration;
let deadline = null;
let timerInterval = null;
function displayTimer() {
  if (deadline !== null) remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  $("#timer-display").textContent = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  if (deadline !== null && remaining === 0) {
    clearInterval(timerInterval);
    timerInterval = null;
    deadline = null;
    $("#timer-toggle").innerHTML = "Начать отсчёт <span>→</span>";
    notice("Время вышло.");
  }
}
function pauseTimer() {
  if (deadline !== null) displayTimer();
  clearInterval(timerInterval);
  timerInterval = null;
  deadline = null;
  $("#timer-toggle").innerHTML = "Начать отсчёт <span>→</span>";
}
$("#set-time").addEventListener("click", () => {
  const minutes = Number($("#minutes").value);
  const seconds = Number($("#seconds").value);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 999 ||
      !Number.isInteger(seconds) || seconds < 0 || seconds > 59 || minutes * 60 + seconds === 0) {
    notice("Укажите время больше нуля: до 999 минут и 59 секунд.", true);
    return;
  }
  pauseTimer();
  duration = remaining = minutes * 60 + seconds;
  displayTimer();
});
$("#timer-toggle").addEventListener("click", () => {
  if (deadline !== null) {
    pauseTimer();
  } else {
    if (remaining === 0) remaining = duration;
    deadline = Date.now() + remaining * 1000;
    $("#timer-toggle").innerHTML = "Пауза <span>Ⅱ</span>";
    displayTimer();
    timerInterval = setInterval(displayTimer, 200);
  }
});
$("#timer-reset").addEventListener("click", () => {
  pauseTimer();
  remaining = duration;
  displayTimer();
});

refresh();
setInterval(refresh, 5000);
