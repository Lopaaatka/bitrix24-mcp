const session = document.currentScript?.dataset.session || "";
const status = document.getElementById("status");

async function finish() {
  if (!session) {
    status.textContent = "Откройте установку из Битрикс24.";
    return;
  }
  const response = await fetch("/api/install/complete", {
    method: "POST",
    headers: { Authorization: `Bearer ${session}`, "Content-Type": "application/json" },
    body: "{}",
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Установка не завершена");
  status.textContent = "Установка завершена. Открываем приложение…";
  finishBitrix(0);
}

function finishBitrix(attempt) {
  try {
    if (window.BX24 && typeof BX24.installFinish === "function") {
      BX24.init(() => BX24.installFinish());
      return;
    }
  } catch {
    status.textContent = "Настройки сохранены. Завершите установку из интерфейса Битрикс24.";
    return;
  }
  if (attempt > 25) {
    status.textContent = "Настройки сохранены. Если мастер установки не закрылся, обновите страницу внутри Битрикс24.";
    return;
  }
  setTimeout(() => finishBitrix(attempt + 1), 200);
}

finish().catch((error) => {
  status.textContent = error.message;
});
