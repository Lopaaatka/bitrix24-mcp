import { config } from "./config.js";
import { assertPortalDomain, restBase } from "./domains.js";
import { logRest, getUser, saveUserTokens, userTokens, getPortal } from "./store.js";

function readBitrixError(body: {
  error?: string | { code?: string; message?: string };
  error_description?: string;
}): { code?: string; message: string } | null {
  if (!body.error) return null;
  if (typeof body.error === "object") {
    return { code: body.error.code, message: body.error.message || body.error.code || "Ошибка REST 3.0" };
  }
  return { code: body.error, message: body.error_description || body.error };
}

export class BitrixError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

type CallOptions = {
  domain: string;
  accessToken: string;
  method: string;
  params?: Record<string, unknown>;
  api?: "classic" | "v3";
  memberId?: string;
  userId?: string;
};

const queues = new Map<string, Promise<void>>();

async function withPortalQueue<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = queues.get(key) || Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  queues.set(key, previous.then(() => current));
  await previous;
  try {
    return await task();
  } finally {
    release();
    if (queues.get(key) === current) queues.delete(key);
  }
}

export async function callBitrix<T = unknown>(options: CallOptions): Promise<T> {
  if (config.demoMode && options.accessToken.startsWith("demo")) {
    return demoResult(options.method, options.params || {}) as T;
  }
  const domain = await assertPortalDomain(options.domain);
  const started = Date.now();
  try {
    const result = await withPortalQueue(domain, async () => {
      const url = `${restBase(domain, options.api || "classic")}${options.method}`;
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ ...(options.params || {}), auth: options.accessToken }),
      });
      const text = await response.text();
      let body: { result?: T; error?: string | { code?: string; message?: string }; error_description?: string };
      try {
        body = JSON.parse(text) as typeof body;
      } catch {
        throw new BitrixError(`Битрикс24 вернул не JSON, HTTP ${response.status}`, undefined, response.status);
      }
      const parsed = readBitrixError(body);
      if (!response.ok || parsed) {
        throw new BitrixError(parsed?.message || `HTTP ${response.status}`, parsed?.code, response.status);
      }
      return body.result as T;
    });
    logRest({
      memberId: options.memberId,
      userId: options.userId,
      method: options.method,
      ok: true,
      durationMs: Date.now() - started,
    });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : "REST error";
    logRest({
      memberId: options.memberId,
      userId: options.userId,
      method: options.method,
      ok: false,
      durationMs: Date.now() - started,
      error: message,
    });
    throw error;
  }
}

export async function refreshUserTokens(memberId: string, userId: string): Promise<string> {
  const user = getUser(memberId, userId);
  const portal = getPortal(memberId);
  if (!user || !portal) throw new BitrixError("Пользователь не авторизован в приложении");
  const tokens = userTokens(user);
  if (config.demoMode && tokens.accessToken.startsWith("demo")) return tokens.accessToken;

  const url = new URL("https://oauth.bitrix24.tech/oauth/token/");
  url.search = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: tokens.refreshToken,
  }).toString();
  const response = await fetch(url);
  const body = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!body.access_token || !body.refresh_token) {
    throw new BitrixError(body.error_description || body.error || "Не удалось продлить токен", body.error);
  }
  saveUserTokens({
    memberId,
    userId,
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresIn: body.expires_in || 3600,
    name: user.name || undefined,
    isAdmin: Boolean(user.is_admin),
  });
  return body.access_token;
}

export async function callAsUser<T = unknown>(
  memberId: string,
  userId: string,
  method: string,
  params?: Record<string, unknown>,
  api: "classic" | "v3" = "classic",
): Promise<T> {
  const portal = getPortal(memberId);
  const user = getUser(memberId, userId);
  if (!portal || !user) throw new BitrixError("Нет сохранённой авторизации пользователя");
  const tokens = userTokens(user);
  try {
    return await callBitrix<T>({
      domain: portal.domain,
      accessToken: tokens.accessToken,
      method,
      params,
      api,
      memberId,
      userId,
    });
  } catch (error) {
    if (error instanceof BitrixError && error.code === "expired_token") {
      const accessToken = await refreshUserTokens(memberId, userId);
      return callBitrix<T>({
        domain: portal.domain,
        accessToken,
        method,
        params,
        api,
        memberId,
        userId,
      });
    }
    throw error;
  }
}

export async function exchangeCode(code: string): Promise<{
  access_token: string;
  refresh_token: string;
  expires_in: number;
  member_id: string;
  client_endpoint: string;
  user_id?: number;
  status?: string;
}> {
  const url = new URL("https://oauth.bitrix24.tech/oauth/token/");
  url.search = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
  }).toString();
  const response = await fetch(url);
  const body = (await response.json()) as Record<string, unknown>;
  if (!body.access_token) {
    throw new BitrixError(String(body.error_description || body.error || "Ошибка обмена кода"));
  }
  return body as {
    access_token: string;
    refresh_token: string;
    expires_in: number;
    member_id: string;
    client_endpoint: string;
    user_id?: number;
    status?: string;
  };
}

export async function fetchAppInfo(accessToken: string): Promise<{
  CODE?: string;
  STATUS?: string;
  PAYMENT_EXPIRED?: string;
  DAYS?: number | null;
  INSTALLED?: boolean;
}> {
  const url = new URL("https://oauth.bitrix24.tech/rest/app.info");
  url.search = new URLSearchParams({ auth: accessToken }).toString();
  const response = await fetch(url);
  const body = (await response.json()) as { result?: Record<string, unknown>; error?: string };
  if (!body.result) throw new BitrixError(body.error || "app.info недоступен");
  return body.result as {
    CODE?: string;
    STATUS?: string;
    PAYMENT_EXPIRED?: string;
    DAYS?: number | null;
    INSTALLED?: boolean;
  };
}

function demoResult(method: string, params: Record<string, unknown>): unknown {
  if (method === "user.current") {
    return { ID: "1", NAME: "Анна", LAST_NAME: "Смирнова", WORK_POSITION: "Руководитель отдела продаж" };
  }
  if (method === "user.admin") return true;
  if (method === "crm.item.list") {
    return {
      items: [
        { id: 101, title: "Поставка оборудования для офиса", stageId: "NEW", opportunity: 240000, assignedById: 1 },
        { id: 102, title: "Продление сервиса на год", stageId: "PREPARATION", opportunity: 86000, assignedById: 1 },
      ],
    };
  }
  if (method === "crm.item.get") {
    return { item: { id: params.id, title: "Поставка оборудования для офиса", stageId: "NEW", opportunity: 240000 } };
  }
  if (method === "tasks.task.list") {
    return {
      tasks: [
        { id: "501", title: "Подготовить коммерческое предложение", status: "2", deadline: "2026-12-22T18:00:00+03:00" },
        { id: "502", title: "Созвон с клиентом по договору", status: "3", deadline: "2026-12-21T16:00:00+03:00" },
      ],
    };
  }
  if (method.endsWith(".add")) return { item: { id: 9001 }, task: { id: 9001 } };
  return { ok: true, method, params };
}
