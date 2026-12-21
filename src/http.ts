import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Request, type Response } from "express";
import { config } from "./config.js";
import { BitrixError, callBitrix, fetchAppInfo } from "./bitrix.js";
import { assertPortalDomain } from "./domains.js";
import {
  applicationToken,
  createSession,
  deletePortalData,
  getPortal,
  getSession,
  getUser,
  listUsers,
  saveUserTokens,
  setPortalSettings,
  updatePortalBilling,
  upsertPortal,
} from "./store.js";
import { portalPlan, activatePro, createYookassaPayment, refreshYookassaPayment } from "./billing.js";
import { createAccessToken, listAccessTokens, revokeAccessToken } from "./tokens.js";
import { handleMcpRequest, unauthorized } from "./mcp.js";
import {
  authorizePage,
  authorizeStart,
  authorizationServerMetadata,
  bitrixCallback,
  protectedResourceMetadata,
  registerClient,
  resolveBearer,
  tokenEndpoint,
} from "./oauth.js";
import { safeEqual } from "./crypto.js";
import { listAvailableTools, TOOLS } from "./tools.js";

const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

function page(name: string): string {
  return readFileSync(join(publicDir, name), "utf8");
}

function bearer(req: Request): string {
  const header = String(req.headers.authorization || "");
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

function sessionOf(req: Request) {
  const token = bearer(req);
  return token ? getSession(token) : undefined;
}

async function bootstrapFromBitrix(req: Request) {
  const body = { ...req.query, ...req.body } as Record<string, string>;
  const domain = await assertPortalDomain(String(body.DOMAIN || body.domain || ""));
  const accessToken = String(body.AUTH_ID || "");
  const refreshToken = String(body.REFRESH_ID || "");
  const memberId = String(body.member_id || "");
  if (!accessToken || !refreshToken || !memberId) {
    throw new Error("Битрикс24 не передал токены приложения");
  }
  const current = await callBitrix<{ ID: string; NAME?: string; LAST_NAME?: string }>({
    domain,
    accessToken,
    method: "user.current",
    memberId,
  });
  const admin = await callBitrix<boolean>({ domain, accessToken, method: "user.admin", memberId }).catch(() => false);
  let status = String(body.status || "");
  let paymentExpired: string | undefined;
  let daysLeft: number | null | undefined;
  try {
    const info = await fetchAppInfo(accessToken);
    status = info.STATUS || status;
    paymentExpired = info.PAYMENT_EXPIRED;
    daysLeft = info.DAYS ?? null;
  } catch {
    // app.info доступен на сервере авторизации; при локальной установке статус берём из запроса.
  }
  upsertPortal({
    memberId,
    domain,
    applicationToken: body.APPLICATION_TOKEN,
    installerUserId: String(current.ID),
    status,
  });
  if (paymentExpired || daysLeft !== undefined) {
    updatePortalBilling(memberId, { status, paymentExpired, daysLeft: daysLeft ?? null });
  }
  saveUserTokens({
    memberId,
    userId: String(current.ID),
    name: [current.NAME, current.LAST_NAME].filter(Boolean).join(" "),
    isAdmin: Boolean(admin),
    accessToken,
    refreshToken,
    expiresIn: Number(body.AUTH_EXPIRES || 3600),
  });
  return { memberId, userId: String(current.ID), session: createSession(memberId, String(current.ID)) };
}

function demoBootstrap() {
  upsertPortal({ memberId: "demo-portal", domain: "demo.bitrix24.ru", applicationToken: "demo-app", installerUserId: "1", status: "L" });
  saveUserTokens({
    memberId: "demo-portal",
    userId: "1",
    name: "Анна Смирнова",
    isAdmin: true,
    accessToken: "demo-access",
    refreshToken: "demo-refresh",
    expiresIn: 3600,
  });
  return createSession("demo-portal", "1");
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' https://api.bitrix24.tech; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors *",
    );
    if (req.path.startsWith("/mcp") || req.path.startsWith("/oauth") || req.path.startsWith("/.well-known")) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept, MCP-Protocol-Version");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true }));
  app.use("/assets", express.static(join(publicDir, "assets")));

  app.get("/health", (_req, res) => {
    res.json({ ok: true, name: config.appName });
  });

  app.get(["/", "/legal/eula", "/legal/privacy"], (req, res) => {
    const file = req.path === "/legal/eula" ? "legal-eula.html" : req.path === "/legal/privacy" ? "legal-privacy.html" : "landing.html";
    res.type("html").send(req.path === "/" ? renderBrand(page(file)) : renderLegal(page(file)));
  });

  const serveApp = async (req: Request, res: Response, file: string) => {
    try {
      let session = "";
      if (req.method === "POST") {
        session = (await bootstrapFromBitrix(req)).session;
      } else if (config.demoMode) {
        session = demoBootstrap();
      }
      const html = renderBrand(page(file)).replaceAll("{{SESSION}}", escapeHtml(session));
      res.type("html").send(html);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Ошибка открытия приложения";
      res.status(400).type("html").send(`<p>${escapeHtml(message)}</p>`);
    }
  };

  app.all("/install", (req, res) => void serveApp(req, res, "install.html"));
  app.all("/app", (req, res) => void serveApp(req, res, "app.html"));

  app.get("/api/state", (req, res) => {
    const session = sessionOf(req);
    if (!session) {
      res.status(401).json({ error: "Нет сессии" });
      return;
    }
    const portal = getPortal(session.member_id);
    const user = getUser(session.member_id, session.user_id);
    if (!portal || !user) {
      res.status(404).json({ error: "Портал не найден" });
      return;
    }
    const plan = portalPlan(session.member_id);
    res.json({
      appName: config.appName,
      portal: portal.domain,
      user: { id: user.user_id, name: user.name, isAdmin: Boolean(user.is_admin) },
      mcpUrl: `${config.publicUrl}/mcp/${portal.connection_id}`,
      plan,
      price: config.proPriceRub,
      trialDays: config.proTrialDays,
      disabledModules: JSON.parse(portal.disabled_modules),
      requireConfirm: Boolean(portal.require_confirm),
      tokens: listAccessTokens(session.member_id, session.user_id),
      users: user.is_admin ? listUsers(session.member_id) : [],
      tools: {
        free: TOOLS.filter((tool) => tool.plan === "free").length,
        pro: TOOLS.filter((tool) => tool.plan === "pro").length,
        available: listAvailableTools(session.member_id).length,
      },
      supportEmail: config.supportEmail,
      supportPhone: config.supportPhone,
      brandSite: config.brandSite,
      paymentsEnabled: Boolean(config.yookassaShopId && config.yookassaSecret),
    });
  });

  app.post("/api/tokens", (req, res) => {
    const session = sessionOf(req);
    if (!session) {
      res.status(401).json({ error: "Нет сессии" });
      return;
    }
    res.json(createAccessToken(session.member_id, session.user_id, String(req.body?.name || "Основной")));
  });

  app.post("/api/tokens/revoke", (req, res) => {
    const session = sessionOf(req);
    if (!session) {
      res.status(401).json({ error: "Нет сессии" });
      return;
    }
    revokeAccessToken(session.member_id, session.user_id, String(req.body?.id || ""));
    res.json({ ok: true });
  });

  app.post("/api/settings", (req, res) => {
    const session = sessionOf(req);
    const user = session ? getUser(session.member_id, session.user_id) : undefined;
    if (!session || !user?.is_admin) {
      res.status(403).json({ error: "Настройки доступны администратору" });
      return;
    }
    const modules = Array.isArray(req.body?.disabledModules) ? req.body.disabledModules.map(String) : [];
    setPortalSettings(session.member_id, modules, req.body?.requireConfirm !== false);
    res.json({ ok: true });
  });

  app.post("/api/install/complete", async (req, res) => {
    const session = sessionOf(req);
    if (!session) {
      res.status(401).json({ error: "Нет сессии" });
      return;
    }
    const portal = getPortal(session.member_id);
    const user = getUser(session.member_id, session.user_id);
    if (!portal || !user) {
      res.status(404).json({ error: "Портал не найден" });
      return;
    }
    try {
      if (!config.demoMode) {
        const { decrypt } = await import("./crypto.js");
        const accessToken = decrypt(user.access_token_enc);
        const handler = `${config.publicUrl}/hooks/bitrix`;
        await bindEvent(portal.domain, accessToken, portal.member_id, user.user_id, "ONAPPUNINSTALL", handler);
        await bindEvent(portal.domain, accessToken, portal.member_id, user.user_id, "ONAPPPAYMENT", handler);
      }
      res.json({ ok: true });
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Установка не завершена" });
    }
  });

  app.post("/api/billing/checkout", async (req, res) => {
    const session = sessionOf(req);
    if (!session) {
      res.status(401).json({ error: "Нет сессии" });
      return;
    }
    try {
      const payment = await createYookassaPayment(session.member_id, `${config.publicUrl}/app`);
      res.json(payment);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : "Оплата недоступна" });
    }
  });

  app.post("/hooks/bitrix", (req, res) => {
    const event = String(req.body?.event || "");
    const auth = req.body?.auth || {};
    const memberId = String(auth.member_id || "");
    const portal = getPortal(memberId);
    const saved = portal ? applicationToken(portal) : null;
    const incoming = String(auth.application_token || "");
    if (!portal || !saved || !incoming || !safeEqual(saved, incoming)) {
      res.status(403).json({ error: "invalid_application_token" });
      return;
    }
    if (event === "ONAPPUNINSTALL") {
      deletePortalData(memberId);
    }
    if (event === "ONAPPPAYMENT") {
      updatePortalBilling(memberId, {
        status: String(req.body?.data?.STATUS || ""),
        paymentExpired: String(req.body?.data?.PAYMENT_EXPIRED || "N"),
        daysLeft: req.body?.data?.DAYS ? Number(req.body.data.DAYS) : null,
      });
    }
    res.json({ ok: true });
  });

  app.post("/billing/yookassa", async (req, res) => {
    const paymentId = String(req.body?.object?.id || "");
    if (paymentId) await refreshYookassaPayment(paymentId);
    res.json({ ok: true });
  });

  app.post("/billing/confirm", (req, res) => {
    if (!config.billingSecret || !safeEqual(String(req.body?.secret || ""), config.billingSecret)) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    activatePro(String(req.body?.memberId || ""), Number(req.body?.days || 30));
    res.json({ ok: true });
  });

  app.get("/.well-known/oauth-protected-resource", (_req, res) => res.json(protectedResourceMetadata()));
  app.get("/.well-known/oauth-protected-resource/mcp/:connectionId", (req, res) => res.json(protectedResourceMetadata(req.params.connectionId)));
  app.get("/.well-known/oauth-authorization-server", (_req, res) => res.json(authorizationServerMetadata()));
  app.get("/.well-known/openid-configuration", (_req, res) => res.json(authorizationServerMetadata()));
  app.post("/oauth/register", registerClient);
  app.get("/oauth/authorize", authorizePage);
  app.post("/oauth/authorize", (req, res) => void authorizeStart(req, res));
  app.get("/oauth/bitrix/callback", (req, res) => void bitrixCallback(req, res));
  app.post("/oauth/token", tokenEndpoint);

  const mcpHandler = async (req: Request, res: Response) => {
    const connectionId = String(req.params.connectionId || "");
    const token = bearer(req);
    const identity = token ? resolveBearer(token) : null;
    if (!identity) {
      unauthorized(res, connectionId || undefined);
      return;
    }
    const portal = getPortal(identity.memberId);
    if (!portal || (connectionId && portal.connection_id !== connectionId)) {
      res.status(403).json({ error: "Токен не принадлежит этому порталу" });
      return;
    }
    await handleMcpRequest(req, res, identity);
  };

  app.all("/mcp/:connectionId", (req, res) => void mcpHandler(req, res));
  app.all("/mcp", (req, res) => void mcpHandler(req, res));

  return app;
}

async function bindEvent(domain: string, accessToken: string, memberId: string, userId: string, event: string, handler: string): Promise<void> {
  try {
    await callBitrix({ domain, accessToken, method: "event.bind", params: { event, handler }, memberId, userId });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (error instanceof BitrixError && /already binded/i.test(message)) return;
    throw error;
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] || char);
}

function renderBrand(html: string): string {
  return html
    .replaceAll("{{APP_NAME}}", escapeHtml(config.appName))
    .replaceAll("{{BRAND_NAME}}", escapeHtml(config.brandName))
    .replaceAll("{{BRAND_SITE}}", escapeHtml(config.brandSite))
    .replaceAll("{{SUPPORT_EMAIL}}", escapeHtml(config.supportEmail))
    .replaceAll("{{SUPPORT_PHONE}}", escapeHtml(config.supportPhone));
}

function renderLegal(html: string): string {
  return renderBrand(html)
    .replaceAll("{{LEGAL_NAME}}", escapeHtml(config.legalName))
    .replaceAll("{{LEGAL_INN}}", escapeHtml(config.legalInn || "не указан"))
    .replaceAll("{{PRICE}}", String(config.proPriceRub));
}
