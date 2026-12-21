import { config } from "./config.js";
import { db, now } from "./db.js";
import { getPortal, updatePortalBilling } from "./store.js";
import { randomToken } from "./crypto.js";

export type Plan = "free" | "pro";

export function portalPlan(memberId: string): { plan: Plan; trial: boolean; proUntil: number | null; reason: string } {
  const portal = getPortal(memberId);
  if (!portal) return { plan: "free", trial: false, proUntil: null, reason: "portal_missing" };
  const ts = now();
  if (portal.pro_until && portal.pro_until > ts) {
    return { plan: "pro", trial: false, proUntil: portal.pro_until, reason: "paid" };
  }
  if (portal.trial_until && portal.trial_until > ts) {
    return { plan: "pro", trial: true, proUntil: portal.trial_until, reason: "trial" };
  }
  if ((portal.status === "D" || portal.status === "T") && portal.payment_expired !== "Y") {
    return { plan: "pro", trial: true, proUntil: null, reason: "market_trial" };
  }
  return { plan: "free", trial: false, proUntil: portal.pro_until, reason: "free" };
}

export function activatePro(memberId: string, days = 30): void {
  const portal = getPortal(memberId);
  const base = portal?.pro_until && portal.pro_until > now() ? portal.pro_until : now();
  updatePortalBilling(memberId, { proUntil: base + days * 24 * 60 * 60 * 1000 });
}

export function recordPayment(memberId: string, provider: string, status: string): string {
  const id = randomToken(12);
  db.prepare("INSERT INTO payments (id, member_id, amount, status, provider, created_at, paid_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    id,
    memberId,
    config.proPriceRub,
    status,
    provider,
    now(),
    status === "succeeded" ? now() : null,
  );
  return id;
}

export async function createYookassaPayment(memberId: string, returnUrl: string): Promise<{ id: string; confirmationUrl: string }> {
  if (!config.yookassaShopId || !config.yookassaSecret) {
    throw new Error("Онлайн-оплата не настроена");
  }
  const idempotence = randomToken(16);
  const auth = Buffer.from(`${config.yookassaShopId}:${config.yookassaSecret}`).toString("base64");
  const response = await fetch("https://api.yookassa.ru/v3/payments", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
      "Idempotence-Key": idempotence,
    },
    body: JSON.stringify({
      amount: { value: config.proPriceRub.toFixed(2), currency: "RUB" },
      capture: true,
      confirmation: { type: "redirect", return_url: returnUrl },
      description: `Pro ${config.appName}`,
      metadata: { member_id: memberId },
    }),
  });
  const body = (await response.json()) as { id?: string; confirmation?: { confirmation_url?: string }; description?: string };
  if (!response.ok || !body.id || !body.confirmation?.confirmation_url) {
    throw new Error(body.description || "Не удалось создать платёж");
  }
  db.prepare("INSERT INTO payments (id, member_id, amount, status, provider, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    body.id,
    memberId,
    config.proPriceRub,
    "pending",
    "yookassa",
    now(),
  );
  return { id: body.id, confirmationUrl: body.confirmation.confirmation_url };
}

export async function refreshYookassaPayment(paymentId: string): Promise<void> {
  if (!config.yookassaShopId || !config.yookassaSecret) return;
  const auth = Buffer.from(`${config.yookassaShopId}:${config.yookassaSecret}`).toString("base64");
  const response = await fetch(`https://api.yookassa.ru/v3/payments/${paymentId}`, {
    headers: { Authorization: `Basic ${auth}` },
  });
  const body = (await response.json()) as { status?: string; metadata?: { member_id?: string } };
  if (body.status === "succeeded" && body.metadata?.member_id) {
    const current = db.prepare("SELECT status FROM payments WHERE id = ?").get(paymentId) as { status: string } | undefined;
    if (current?.status === "succeeded") return;
    db.prepare("UPDATE payments SET status = ?, paid_at = ? WHERE id = ?").run("succeeded", now(), paymentId);
    activatePro(body.metadata.member_id, 30);
  }
}
