import { db, now } from "./db.js";
import { hashToken, randomToken } from "./crypto.js";

export function createAccessToken(memberId: string, userId: string, name: string): { id: string; token: string; prefix: string } {
  const token = `mcp_${randomToken(24)}`;
  const id = randomToken(8);
  const prefix = token.slice(0, 10);
  const safeName = name.trim().slice(0, 80) || "Основной";
  db.prepare(`
    INSERT INTO access_tokens (id, member_id, user_id, token_hash, prefix, name, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, memberId, userId, hashToken(token), prefix, safeName, now());
  return { id, token, prefix };
}

export function listAccessTokens(memberId: string, userId: string) {
  return db.prepare(`
    SELECT id, prefix, name, created_at, last_used_at, revoked_at
    FROM access_tokens WHERE member_id = ? AND user_id = ? ORDER BY created_at DESC
  `).all(memberId, userId);
}

export function revokeAccessToken(memberId: string, userId: string, id: string): void {
  db.prepare("UPDATE access_tokens SET revoked_at = ? WHERE id = ? AND member_id = ? AND user_id = ?").run(now(), id, memberId, userId);
}
