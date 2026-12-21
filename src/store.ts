import { db, now } from "./db.js";
import { decrypt, encrypt, hashToken, randomToken } from "./crypto.js";
import { config } from "./config.js";

export type Portal = {
  member_id: string;
  domain: string;
  connection_id: string;
  application_token_enc: string | null;
  installer_user_id: string | null;
  status: string | null;
  payment_expired: string | null;
  days_left: number | null;
  pro_until: number | null;
  trial_until: number | null;
  disabled_modules: string;
  require_confirm: number;
  installed_at: number;
  updated_at: number;
};

export type PortalUser = {
  member_id: string;
  user_id: string;
  name: string | null;
  is_admin: number;
  access_token_enc: string;
  refresh_token_enc: string;
  expires_at: number;
  updated_at: number;
};

export function getPortal(memberId: string): Portal | undefined {
  return db.prepare("SELECT * FROM portals WHERE member_id = ?").get(memberId) as Portal | undefined;
}

export function getPortalByConnection(connectionId: string): Portal | undefined {
  return db.prepare("SELECT * FROM portals WHERE connection_id = ?").get(connectionId) as Portal | undefined;
}

export function upsertPortal(input: {
  memberId: string;
  domain: string;
  applicationToken?: string;
  installerUserId?: string;
  status?: string;
}): Portal {
  const existing = getPortal(input.memberId);
  const ts = now();
  if (!existing) {
    const trialUntil = ts + config.proTrialDays * 24 * 60 * 60 * 1000;
    db.prepare(`
      INSERT INTO portals (
        member_id, domain, connection_id, application_token_enc, installer_user_id,
        status, trial_until, installed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.memberId,
      input.domain,
      randomToken(18),
      input.applicationToken ? encrypt(input.applicationToken) : null,
      input.installerUserId || null,
      input.status || null,
      trialUntil,
      ts,
      ts,
    );
  } else {
    db.prepare(`
      UPDATE portals SET
        domain = ?,
        application_token_enc = COALESCE(?, application_token_enc),
        installer_user_id = COALESCE(?, installer_user_id),
        status = COALESCE(?, status),
        updated_at = ?
      WHERE member_id = ?
    `).run(
      input.domain,
      input.applicationToken ? encrypt(input.applicationToken) : null,
      input.installerUserId || null,
      input.status || null,
      ts,
      input.memberId,
    );
  }
  return getPortal(input.memberId)!;
}

export function saveUserTokens(input: {
  memberId: string;
  userId: string;
  name?: string;
  isAdmin?: boolean;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}): void {
  db.prepare(`
    INSERT INTO users (member_id, user_id, name, is_admin, access_token_enc, refresh_token_enc, expires_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(member_id, user_id) DO UPDATE SET
      name = COALESCE(excluded.name, users.name),
      is_admin = excluded.is_admin,
      access_token_enc = excluded.access_token_enc,
      refresh_token_enc = excluded.refresh_token_enc,
      expires_at = excluded.expires_at,
      updated_at = excluded.updated_at
  `).run(
    input.memberId,
    input.userId,
    input.name || null,
    input.isAdmin ? 1 : 0,
    encrypt(input.accessToken),
    encrypt(input.refreshToken),
    now() + input.expiresIn * 1000,
    now(),
  );
}

export function getUser(memberId: string, userId: string): PortalUser | undefined {
  return db.prepare("SELECT * FROM users WHERE member_id = ? AND user_id = ?").get(memberId, userId) as PortalUser | undefined;
}

export function listUsers(memberId: string): Array<Pick<PortalUser, "user_id" | "name" | "is_admin" | "updated_at">> {
  return db.prepare("SELECT user_id, name, is_admin, updated_at FROM users WHERE member_id = ? ORDER BY updated_at DESC").all(memberId) as Array<Pick<PortalUser, "user_id" | "name" | "is_admin" | "updated_at">>;
}

export function userTokens(user: PortalUser): { accessToken: string; refreshToken: string } {
  return {
    accessToken: decrypt(user.access_token_enc),
    refreshToken: decrypt(user.refresh_token_enc),
  };
}

export function applicationToken(portal: Portal): string | null {
  return portal.application_token_enc ? decrypt(portal.application_token_enc) : null;
}

export function createSession(memberId: string, userId: string): string {
  const token = randomToken();
  db.prepare("INSERT INTO sessions (token_hash, member_id, user_id, expires_at) VALUES (?, ?, ?, ?)").run(
    hashToken(token),
    memberId,
    userId,
    now() + 12 * 60 * 60 * 1000,
  );
  return token;
}

export function getSession(token: string): { member_id: string; user_id: string } | undefined {
  return db.prepare("SELECT member_id, user_id FROM sessions WHERE token_hash = ? AND expires_at > ?").get(hashToken(token), now()) as
    | { member_id: string; user_id: string }
    | undefined;
}

export function deletePortalData(memberId: string): void {
  const tables = ["users", "sessions", "access_tokens", "oauth_codes", "oauth_tokens", "payments", "rest_logs"];
  for (const table of tables) {
    db.prepare(`DELETE FROM ${table} WHERE member_id = ?`).run(memberId);
  }
  db.prepare("DELETE FROM portals WHERE member_id = ?").run(memberId);
}

export function updatePortalBilling(memberId: string, patch: { status?: string; paymentExpired?: string; daysLeft?: number | null; proUntil?: number | null }): void {
  const portal = getPortal(memberId);
  if (!portal) return;
  db.prepare(`
    UPDATE portals SET
      status = COALESCE(?, status),
      payment_expired = COALESCE(?, payment_expired),
      days_left = COALESCE(?, days_left),
      pro_until = COALESCE(?, pro_until),
      updated_at = ?
    WHERE member_id = ?
  `).run(
    patch.status ?? null,
    patch.paymentExpired ?? null,
    patch.daysLeft ?? null,
    patch.proUntil ?? null,
    now(),
    memberId,
  );
}

export function setPortalSettings(memberId: string, disabledModules: string[], requireConfirm: boolean): void {
  db.prepare("UPDATE portals SET disabled_modules = ?, require_confirm = ?, updated_at = ? WHERE member_id = ?").run(
    JSON.stringify(disabledModules),
    requireConfirm ? 1 : 0,
    now(),
    memberId,
  );
}

export function logRest(entry: { memberId?: string; userId?: string; method: string; ok: boolean; durationMs: number; error?: string }): void {
  db.prepare("INSERT INTO rest_logs (ts, member_id, user_id, method, ok, duration_ms, error) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    now(),
    entry.memberId || null,
    entry.userId || null,
    entry.method,
    entry.ok ? 1 : 0,
    entry.durationMs,
    entry.error || null,
  );
}
