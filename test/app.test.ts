import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

process.env.DEMO_MODE = "true";
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "b24mcp-"));
process.env.PUBLIC_URL = "http://127.0.0.1:0";
process.env.TOKEN_ENCRYPTION_KEY = "a".repeat(64);

const { createApp } = await import("../src/http.ts");
const { normalizeDomain, isCloudDomain } = await import("../src/domains.ts");
const { encrypt, decrypt } = await import("../src/crypto.ts");
const { TOOLS, calendarMeetingParams } = await import("../src/tools.ts");

test("облачный домен Битрикс24 распознаётся", () => {
  assert.equal(isCloudDomain("company.bitrix24.ru"), true);
  assert.equal(normalizeDomain("https://Company.bitrix24.ru/crm/"), "company.bitrix24.ru");
  assert.equal(isCloudDomain("evil.example"), false);
});

test("шифрование токенов обратимо", () => {
  const secret = "refresh-token-value";
  assert.equal(decrypt(encrypt(secret)), secret);
});

test("каталог инструментов покрывает CRM, задачи и дополнительные модули", () => {
  const names = new Set(TOOLS.map((tool) => tool.name));
  for (const name of ["crm_deal_list", "task_add", "crm_funnel_list", "calendar_event_add", "note_document_get", "mail_message_list", "crm_productrow_list", "salescenter_payment_url"]) {
    assert.equal(names.has(name), true, name);
  }
  assert.equal(TOOLS.some((tool) => tool.name.includes("?")), false);
});

test("участники календаря включают флаг встречи", () => {
  assert.deepEqual(calendarMeetingParams({}, "add"), {});
  assert.deepEqual(calendarMeetingParams({ attendees: [7, 9] }, "add"), {
    is_meeting: "Y",
    attendees: [7, 9],
    meeting: { notify: true, reinvite: false, allow_invite: false, hide_guests: false },
  });
  assert.deepEqual(calendarMeetingParams({ isMeeting: true }, "add").is_meeting, "Y");
  assert.equal(calendarMeetingParams({ isMeeting: false, attendees: [7] }, "add").is_meeting, "Y");
  assert.deepEqual(calendarMeetingParams({ name: "Планёрка" }, "update"), {});
  assert.deepEqual(calendarMeetingParams({ attendees: [7] }, "update"), { is_meeting: "Y", attendees: [7] });
  assert.deepEqual(calendarMeetingParams({ isMeeting: false }, "update"), { is_meeting: "N" });
});

test("демо-приложение отдаёт состояние, токен и отвечает MCP", async () => {
  const app = createApp();
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const started = app.listen(0, "127.0.0.1", () => resolve(started));
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const base = `http://127.0.0.1:${port}`;
  try {
    const oauthReturn = await fetch(`${base}/app?code=expired&state=missing`);
    assert.equal(oauthReturn.status, 400);
    assert.match(await oauthReturn.text(), /Сессия авторизации истекла/);

    const page = await fetch(`${base}/app`);
    assert.equal(page.status, 200);
    const html = await page.text();
    const session = html.match(/data-session="([^"]+)"/)?.[1];
    assert.ok(session);

    const stateResponse = await fetch(`${base}/api/state`, { headers: { Authorization: `Bearer ${session}` } });
    const state = await stateResponse.json();
    assert.equal(state.portal, "demo.bitrix24.ru");
    assert.equal(state.plan.reason, "marketplace");
    assert.equal(state.tools.available, TOOLS.length);
    assert.match(state.mcpUrl, /\/mcp\//);
    const mcpUrl = `${base}/mcp/${String(state.mcpUrl).split("/mcp/")[1]}`;

    const created = await fetch(`${base}/api/tokens`, {
      method: "POST",
      headers: { Authorization: `Bearer ${session}`, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Тест" }),
    });
    const tokenBody = await created.json();
    assert.match(tokenBody.token, /^mcp_/);

    const unauthorized = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } }),
    });
    assert.equal(unauthorized.status, 401);
    assert.match(String(unauthorized.headers.get("www-authenticate")), /resource_metadata/);

    const initialized = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenBody.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      }),
    });
    assert.equal(initialized.status, 200);
    const initBody = await initialized.json();
    assert.equal(initBody.result.serverInfo.name, "bitrix24-mcp-gateway");

    const listed = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenBody.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    const listBody = await listed.json();
    const toolNames = listBody.result.tools.map((tool: { name: string }) => tool.name);
    assert.equal(toolNames.includes("crm_deal_list"), true);
    assert.equal(toolNames.includes("portal_whoami"), true);
    assert.equal(toolNames.includes("salescenter_payment_url"), true);
    assert.equal(toolNames.includes("user_get"), true);

    const rejected = await fetch(`${base}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["javascript:alert(1)"] }),
    });
    assert.equal(rejected.status, 400);

    const called = await fetch(mcpUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenBody.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "portal_whoami", arguments: {} } }),
    });
    const callBody = await called.json();
    assert.match(callBody.result.content[0].text, /Смирнова/);
  } finally {
    server.close();
  }
});
