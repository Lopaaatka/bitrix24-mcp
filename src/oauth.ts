import { createHash } from "node:crypto";
import type { Request, Response } from "express";
import { config } from "./config.js";
import { db, now } from "./db.js";
import { hashToken, randomToken, safeEqual } from "./crypto.js";
import { assertPortalDomain } from "./domains.js";
import { callBitrix, exchangeCode } from "./bitrix.js";
import { getPortalByConnection, saveUserTokens, upsertPortal } from "./store.js";

function issuer(): string {
  return config.publicUrl;
}

export function protectedResourceMetadata(connectionId?: string) {
  const resource = connectionId ? `${config.publicUrl}/mcp/${connectionId}` : `${config.publicUrl}/mcp`;
  return {
    resource,
    authorization_servers: [issuer()],
    bearer_methods_supported: ["header"],
    scopes_supported: ["mcp"],
  };
}

export function authorizationServerMetadata() {
  return {
    issuer: issuer(),
    authorization_endpoint: `${issuer()}/oauth/authorize`,
    token_endpoint: `${issuer()}/oauth/token`,
    registration_endpoint: `${issuer()}/oauth/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    scopes_supported: ["mcp"],
  };
}

function allowedRedirect(uri: string): boolean {
  try {
    const url = new URL(uri);
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) return true;
    return !["javascript:", "data:", "file:", "http:"].includes(url.protocol);
  } catch {
    return false;
  }
}

export function registerClient(req: Request, res: Response): void {
  const redirectUris = Array.isArray(req.body?.redirect_uris) ? req.body.redirect_uris.map(String) : [];
  if (!redirectUris.length || redirectUris.some((uri: string) => !allowedRedirect(uri))) {
    res.status(400).json({ error: "invalid_client_metadata" });
    return;
  }
  const clientId = randomToken(16);
  db.prepare("INSERT INTO oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)").run(
    clientId,
    String(req.body?.client_name || "MCP client"),
    JSON.stringify(redirectUris),
    now(),
  );
  res.status(201).json({
    client_id: clientId,
    client_name: req.body?.client_name || "MCP client",
    redirect_uris: redirectUris,
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  });
}

function clientRedirects(clientId: string): string[] | null {
  const row = db.prepare("SELECT redirect_uris FROM oauth_clients WHERE client_id = ?").get(clientId) as { redirect_uris: string } | undefined;
  return row ? (JSON.parse(row.redirect_uris) as string[]) : null;
}

export function authorizePage(req: Request, res: Response): void {
  const clientId = String(req.query.client_id || "");
  const redirectUri = String(req.query.redirect_uri || "");
  const state = String(req.query.state || "");
  const challenge = String(req.query.code_challenge || "");
  const method = String(req.query.code_challenge_method || "");
  const resource = String(req.query.resource || "");
  const responseType = String(req.query.response_type || "code");
  const redirects = clientRedirects(clientId);
  if (!redirects || !redirects.includes(redirectUri) || method !== "S256" || !challenge || responseType !== "code") {
    res.status(400).send("Некорректный запрос авторизации MCP");
    return;
  }
  const connectionId = resource.includes("/mcp/") ? resource.split("/mcp/")[1] : "";
  const portal = connectionId ? getPortalByConnection(connectionId) : undefined;
  res.type("html").send(`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Подключение к Битрикс24</title>
<style>
body{margin:0;font-family:Georgia,serif;background:#f4f6f5;color:#16191b}
.card{max-width:460px;margin:8vh auto;background:#fff;padding:28px;border:1px solid #d7dedb}
.brand{font-family:ui-monospace,Menlo,monospace;font-size:13px;color:#5a6468;margin:0 0 10px}
.brand span{color:#0e3a5c}
h1{font-size:26px;margin:0 0 8px}p{color:#5a6468;line-height:1.45;font-family:Arial,sans-serif}
input,button{width:100%;box-sizing:border-box;font:inherit;padding:12px 14px}
input{border:1px solid #c6cdd3;margin:12px 0}
button{border:0;background:#0e3a5c;color:#fff;font-weight:600;cursor:pointer}
</style></head><body><div class="card">
<p class="brand">NSL<span>-</span>Marketing</p>
<h1>Разрешить доступ к порталу</h1>
<p>Нейросеть получит доступ к данным Битрикс24 только в рамках ваших прав. Укажите адрес портала и войдите в Битрикс24.</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="client_id" value="${escapeHtml(clientId)}">
<input type="hidden" name="redirect_uri" value="${escapeHtml(redirectUri)}">
<input type="hidden" name="state" value="${escapeHtml(state)}">
<input type="hidden" name="code_challenge" value="${escapeHtml(challenge)}">
<input type="hidden" name="resource" value="${escapeHtml(resource)}">
<input name="domain" placeholder="company.bitrix24.ru" value="${escapeHtml(portal?.domain || "")}" required>
<button type="submit">Войти через Битрикс24</button>
</form></div></body></html>`);
}

export async function authorizeStart(req: Request, res: Response): Promise<void> {
  try {
    const clientId = String(req.body.client_id || "");
    const redirectUri = String(req.body.redirect_uri || "");
    const challenge = String(req.body.code_challenge || "");
    const redirects = clientRedirects(clientId);
    if (!redirects || !redirects.includes(redirectUri) || !challenge) {
      res.status(400).send("Некорректный запрос авторизации MCP");
      return;
    }
    const domain = await assertPortalDomain(String(req.body.domain || ""));
    const state = randomToken(16);
    db.prepare("INSERT INTO oauth_states (state, payload, expires_at) VALUES (?, ?, ?)").run(
      state,
      JSON.stringify({
        clientId,
        redirectUri,
        clientState: req.body.state,
        challenge,
        resource: req.body.resource,
        domain,
      }),
      now() + 10 * 60 * 1000,
    );
    const url = new URL(`https://${domain}/oauth/authorize/`);
    url.searchParams.set("client_id", config.clientId);
    url.searchParams.set("state", state);
    res.redirect(url.toString());
  } catch (error) {
    res.status(400).send(error instanceof Error ? error.message : "Ошибка авторизации");
  }
}

export async function bitrixCallback(req: Request, res: Response): Promise<void> {
  const code = String(req.query.code || "");
  const state = String(req.query.state || "");
  const row = db.prepare("SELECT payload FROM oauth_states WHERE state = ? AND expires_at > ?").get(state, now()) as { payload: string } | undefined;
  if (!row || !code) {
    res.status(400).send("Сессия авторизации истекла. Начните подключение заново.");
    return;
  }
  db.prepare("DELETE FROM oauth_states WHERE state = ?").run(state);
  const payload = JSON.parse(row.payload) as {
    clientId: string;
    redirectUri: string;
    clientState: string;
    challenge: string;
    resource: string;
    domain: string;
  };
  const tokens = await exchangeCode(code);
  const domain = await assertPortalDomain(payload.domain);
  const current = await callBitrix<{ ID: string; NAME?: string; LAST_NAME?: string }>({
    domain,
    accessToken: tokens.access_token,
    method: "user.current",
  });
  const admin = await callBitrix<boolean>({
    domain,
    accessToken: tokens.access_token,
    method: "user.admin",
  }).catch(() => false);
  const connectionId = payload.resource.includes("/mcp/") ? payload.resource.split("/mcp/")[1] : "";
  const existing = connectionId ? getPortalByConnection(connectionId) : undefined;
  if (existing && existing.member_id !== tokens.member_id) {
    res.status(403).send("Этот адрес MCP принадлежит другому порталу.");
    return;
  }
  upsertPortal({ memberId: tokens.member_id, domain, status: tokens.status });
  saveUserTokens({
    memberId: tokens.member_id,
    userId: String(current.ID),
    name: [current.NAME, current.LAST_NAME].filter(Boolean).join(" "),
    isAdmin: Boolean(admin),
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in || 3600,
  });
  const authCode = randomToken(24);
  db.prepare(`
    INSERT INTO oauth_codes (code_hash, client_id, redirect_uri, code_challenge, member_id, user_id, resource, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(hashToken(authCode), payload.clientId, payload.redirectUri, payload.challenge, tokens.member_id, String(current.ID), payload.resource, now() + 5 * 60 * 1000);
  const redirect = new URL(payload.redirectUri);
  redirect.searchParams.set("code", authCode);
  if (payload.clientState) redirect.searchParams.set("state", payload.clientState);
  res.redirect(redirect.toString());
}

function pkce(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function tokenEndpoint(req: Request, res: Response): void {
  const grant = String(req.body.grant_type || "");
  if (grant === "authorization_code") {
    const code = String(req.body.code || "");
    const verifier = String(req.body.code_verifier || "");
    const redirectUri = String(req.body.redirect_uri || "");
    const clientId = String(req.body.client_id || "");
    const row = db.prepare("SELECT * FROM oauth_codes WHERE code_hash = ?").get(hashToken(code)) as
      | { client_id: string; redirect_uri: string; code_challenge: string; member_id: string; user_id: string; expires_at: number }
      | undefined;
    db.prepare("DELETE FROM oauth_codes WHERE code_hash = ?").run(hashToken(code));
    if (!row || row.expires_at < now() || row.client_id !== clientId || row.redirect_uri !== redirectUri || !safeEqual(pkce(verifier), row.code_challenge)) {
      res.status(400).json({ error: "invalid_grant" });
      return;
    }
    res.json(issueTokens(row.client_id, row.member_id, row.user_id));
    return;
  }
  if (grant === "refresh_token") {
    const refresh = String(req.body.refresh_token || "");
    const row = db.prepare("SELECT * FROM oauth_tokens WHERE refresh_hash = ?").get(hashToken(refresh)) as
      | { client_id: string; member_id: string; user_id: string; refresh_expires_at: number }
      | undefined;
    if (!row || row.refresh_expires_at < now()) {
      res.status(400).json({ error: "invalid_grant" });
      return;
    }
    db.prepare("DELETE FROM oauth_tokens WHERE refresh_hash = ?").run(hashToken(refresh));
    res.json(issueTokens(row.client_id, row.member_id, row.user_id));
    return;
  }
  res.status(400).json({ error: "unsupported_grant_type" });
}

function issueTokens(clientId: string, memberId: string, userId: string) {
  const access = randomToken();
  const refresh = randomToken();
  db.prepare(`
    INSERT INTO oauth_tokens (token_hash, refresh_hash, client_id, member_id, user_id, expires_at, refresh_expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(hashToken(access), hashToken(refresh), clientId, memberId, userId, now() + 60 * 60 * 1000, now() + 30 * 24 * 60 * 60 * 1000);
  return {
    access_token: access,
    refresh_token: refresh,
    token_type: "Bearer",
    expires_in: 3600,
    scope: "mcp",
  };
}

export function resolveBearer(token: string): { memberId: string; userId: string } | null {
  const personal = db.prepare("SELECT member_id, user_id FROM access_tokens WHERE token_hash = ? AND revoked_at IS NULL").get(hashToken(token)) as
    | { member_id: string; user_id: string }
    | undefined;
  if (personal) {
    db.prepare("UPDATE access_tokens SET last_used_at = ? WHERE token_hash = ?").run(now(), hashToken(token));
    return { memberId: personal.member_id, userId: personal.user_id };
  }
  const oauth = db.prepare("SELECT member_id, user_id FROM oauth_tokens WHERE token_hash = ? AND expires_at > ?").get(hashToken(token), now()) as
    | { member_id: string; user_id: string }
    | undefined;
  if (oauth) return { memberId: oauth.member_id, userId: oauth.user_id };
  return null;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] || char);
}
