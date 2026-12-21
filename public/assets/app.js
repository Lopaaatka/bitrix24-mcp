const session = document.currentScript?.dataset.session || "";
const guides = {
  ChatGPT: [
    "Откройте ChatGPT и включите режим разработчика: Настройки → Приложения и коннекторы → Дополнительные настройки.",
    "Создайте коннектор, укажите имя и вставьте адрес MCP-сервера.",
    "Выберите авторизацию OAuth, подтвердите условия и войдите в свой Битрикс24.",
    "В новом чате включите коннектор и сформулируйте задачу, например: «Покажи мои открытые сделки».",
  ],
  Claude: [
    "Откройте Claude → Settings → Connectors → Add custom connector.",
    "Вставьте адрес MCP-сервера.",
    "Если Claude запросит авторизацию, пройдите вход в Битрикс24. Для клиентов без OAuth создайте токен и передайте его как Bearer.",
    "Включите коннектор в чате.",
  ],
  Cursor: [
    "Откройте настройки MCP в Cursor и добавьте сервер с транспортом Streamable HTTP.",
    "Укажите адрес MCP-сервера.",
    "Добавьте заголовок Authorization: Bearer и токен из блока «Токены доступа».",
    "Проверьте подключение запросом «Кто я в Битрикс24?».",
  ],
  Grok: [
    "В интерфейсе Grok откройте подключение пользовательского MCP-сервера, если оно доступно в вашем тарифе.",
    "Вставьте адрес MCP-сервера и пройдите авторизацию.",
    "Если клиент принимает только токен, создайте токен доступа в этом приложении.",
  ],
  "Алиса AI": [
    "В Yandex AI Studio создайте MCP-сервер с транспортом Streamable HTTP.",
    "Укажите адрес MCP-сервера из этого приложения.",
    "В поле токена вставьте токен доступа. Имя заголовка — Authorization, значение — сам токен, если студия добавляет Bearer сама, либо Bearer и токен.",
  ],
  Gemini: [
    "Добавьте пользовательский MCP-коннектор в клиенте, который поддерживает удалённый MCP.",
    "Вставьте адрес сервера и завершите OAuth-вход в Битрикс24 либо укажите токен доступа.",
  ],
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      Authorization: `Bearer ${session}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Ошибка запроса");
  return body;
}

function renderGuides() {
  const tabs = document.getElementById("guides");
  const names = Object.keys(guides);
  tabs.innerHTML = names.map((name, index) => `<button type="button" data-guide="${name}" class="${index === 0 ? "active" : ""}">${name}</button>`).join("");
  const show = (name) => {
    document.getElementById("guideBody").innerHTML = `<ol>${guides[name].map((step) => `<li>${step}</li>`).join("")}</ol>`;
    tabs.querySelectorAll("button").forEach((button) => button.classList.toggle("active", button.dataset.guide === name));
  };
  tabs.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button) show(button.dataset.guide);
  });
  show(names[0]);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function renderTokens(tokens) {
  const list = document.getElementById("tokenList");
  if (!tokens.length) {
    list.innerHTML = `<p class="muted">Активных токенов пока нет.</p>`;
    return;
  }
  list.innerHTML = tokens.map((token) => `
    <div class="token">
      <div>
        <strong>${escapeHtml(token.name)}</strong>
        <div class="muted">${escapeHtml(token.prefix)}… ${token.revoked_at ? "отозван" : "активен"}</div>
      </div>
      ${token.revoked_at ? "" : `<button class="danger" data-revoke="${token.id}" type="button">Отозвать</button>`}
    </div>
  `).join("");
}

async function load() {
  if (!session) {
    document.getElementById("subtitle").textContent = "Откройте приложение из меню Битрикс24.";
    return;
  }
  const state = await api("/api/state");
  document.getElementById("subtitle").textContent = `${state.user.name || "Сотрудник"} · ${state.portal}`;
  document.getElementById("mcpUrl").value = state.mcpUrl;
  const badge = document.getElementById("planBadge");
  badge.textContent = state.plan.plan === "pro" ? (state.plan.trial ? "Pro, пробный период" : "Pro") : "Free";
  badge.classList.toggle("pro", state.plan.plan === "pro");
  document.getElementById("planText").textContent = state.plan.plan === "pro"
    ? `Доступно инструментов: ${state.tools.available}.`
    : `Сейчас доступны базовые инструменты CRM и задач: ${state.tools.available}.`;
  document.getElementById("price").textContent = `${state.price} ₽ / месяц`;
  document.getElementById("support").textContent = `${state.supportEmail} · ${state.supportPhone}. Ответ в рабочие дни. Сайт: nsl-marketing.ru.`;
  document.getElementById("buyPro").disabled = !state.paymentsEnabled;
  document.getElementById("buyPro").textContent = state.paymentsEnabled ? "Оформить Pro" : "Оплата Pro подключается разработчиком";
  renderTokens(state.tokens);
  const admin = document.getElementById("adminCard");
  if (!state.user.isAdmin) admin.classList.add("hidden");
  document.getElementById("requireConfirm").checked = state.requireConfirm;
  const modules = [
    ["crm", "CRM"], ["tasks", "Задачи"], ["users", "Сотрудники"], ["calendar", "Календарь"], ["catalog", "Каталог"],
    ["disk", "Диск"], ["im", "Чаты"], ["bizproc", "Бизнес-процессы"], ["telephony", "Телефония"], ["mail", "Почта"],
    ["openlines", "Открытые линии"], ["log", "Живая лента"], ["timeman", "Рабочее время"], ["documents", "Документы"],
    ["lists", "Списки"], ["sale", "Заказы"], ["landing", "Сайты"], ["note", "База знаний"], ["org", "Структура"],
    ["groups", "Проекты"], ["booking", "Онлайн-запись"],
  ];
  document.getElementById("modules").innerHTML = modules.map(([module, label]) => `
    <label><input type="checkbox" data-module="${module}" ${state.disabledModules.includes(module) ? "" : "checked"}> ${label}</label>
  `).join("");
}

document.getElementById("copyUrl").addEventListener("click", async () => {
  await navigator.clipboard.writeText(document.getElementById("mcpUrl").value);
});
document.getElementById("createToken").addEventListener("click", async () => {
  const created = await api("/api/tokens", { method: "POST", body: JSON.stringify({ name: document.getElementById("tokenName").value }) });
  const box = document.getElementById("freshToken");
  box.classList.remove("hidden");
  box.textContent = `Скопируйте токен сейчас: ${created.token}`;
  await load();
});
document.getElementById("tokenList").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-revoke]");
  if (!button) return;
  await api("/api/tokens/revoke", { method: "POST", body: JSON.stringify({ id: button.dataset.revoke }) });
  await load();
});
document.getElementById("saveSettings").addEventListener("click", async () => {
  const disabledModules = [...document.querySelectorAll("[data-module]")].filter((input) => !input.checked).map((input) => input.dataset.module);
  await api("/api/settings", {
    method: "POST",
    body: JSON.stringify({ disabledModules, requireConfirm: document.getElementById("requireConfirm").checked }),
  });
  await load();
});
document.getElementById("buyPro").addEventListener("click", async () => {
  const payment = await api("/api/billing/checkout", { method: "POST", body: "{}" });
  window.open(payment.confirmationUrl, "_blank");
});

renderGuides();
load().catch((error) => {
  document.getElementById("subtitle").textContent = error.message;
});
