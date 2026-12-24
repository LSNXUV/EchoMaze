import type { Env } from './env';
import { errorJson, isSecureRequest, parseCookies, serializeCookie } from './http';

export const SESSION_COOKIE = 'echomaze_session';
export const OAUTH_COOKIE = 'echomaze_oauth';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;
export const OAUTH_TTL_SECONDS = 60 * 10;

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
}

interface SessionUserRow {
  id: string;
  email: string;
  name: string;
  is_admin: number;
  expires_at: number;
}

export interface OAuthStatePayload {
  state: string;
  codeVerifier: string;
  next: string;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToString(value: string): string {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function stringToBase64Url(value: string): string {
  return bytesToBase64Url(new TextEncoder().encode(value));
}

export function randomToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToBase64Url(new Uint8Array(digest));
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function encodeOAuthState(payload: OAuthStatePayload): string {
  return stringToBase64Url(JSON.stringify(payload));
}

export function decodeOAuthState(raw: string | undefined): OAuthStatePayload | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(base64UrlToString(raw)) as Partial<OAuthStatePayload>;
    if (typeof parsed.state !== 'string' || typeof parsed.codeVerifier !== 'string' || typeof parsed.next !== 'string') {
      return null;
    }
    return { state: parsed.state, codeVerifier: parsed.codeVerifier, next: parsed.next };
  } catch {
    return null;
  }
}

function parseAllowlist(raw: string | undefined, lowercase: boolean): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(/[\s,;]+/)
      .map((item) => (lowercase ? item.trim().toLowerCase() : item.trim()))
      .filter(Boolean),
  );
}

export function isServerAdmin(user: Pick<SessionUserRow, 'id' | 'email' | 'is_admin'>, env: Env): boolean {
  if (Number(user.is_admin) === 1) return true;
  const adminEmails = parseAllowlist(env.ADMIN_EMAILS, true);
  if (user.email && adminEmails.has(user.email.trim().toLowerCase())) return true;
  const adminIds = parseAllowlist(env.ADMIN_USER_IDS, false);
  if (adminIds.has(user.id)) return true;
  return false;
}

export async function readSessionUser(request: Request, env: Env): Promise<AuthenticatedUser | null> {
  if (!env.DB) return null;
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.is_admin, s.expires_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?
     LIMIT 1`,
  )
    .bind(tokenHash)
    .first<SessionUserRow>();
  if (!row) return null;
  if (Number(row.expires_at) <= Date.now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    isAdmin: isServerAdmin(row, env),
  };
}

export async function createSession(db: D1Database, userId: string): Promise<string> {
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_SECONDS * 1000;
  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, userId, expiresAt, new Date(now).toISOString())
    .run();
  // Clean up expired sessions for this user opportunistically.
  await db.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?').bind(userId, now).run();
  return token;
}

export async function deleteSessionFromRequest(request: Request, db: D1Database): Promise<void> {
  const token = parseCookies(request)[SESSION_COOKIE];
  if (!token) return;
  const tokenHash = await sha256Hex(token);
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

export function buildSessionCookie(request: Request, token: string): string {
  return serializeCookie(SESSION_COOKIE, token, {
    maxAge: SESSION_TTL_SECONDS,
    secure: isSecureRequest(request),
    sameSite: 'Lax',
    httpOnly: true,
    path: '/',
  });
}

export function clearSessionCookie(request: Request): string {
  return serializeCookie(SESSION_COOKIE, '', {
    maxAge: 0,
    secure: isSecureRequest(request),
    sameSite: 'Lax',
    httpOnly: true,
    path: '/',
  });
}

export function buildOAuthCookie(request: Request, value: string): string {
  return serializeCookie(OAUTH_COOKIE, value, {
    maxAge: OAUTH_TTL_SECONDS,
    secure: isSecureRequest(request),
    sameSite: 'Lax',
    httpOnly: true,
    path: '/',
  });
}

export function clearOAuthCookie(request: Request): string {
  return serializeCookie(OAUTH_COOKIE, '', {
    maxAge: 0,
    secure: isSecureRequest(request),
    sameSite: 'Lax',
    httpOnly: true,
    path: '/',
  });
}

export async function requireUser(
  request: Request,
  env: Env,
): Promise<{ user: AuthenticatedUser; db: D1Database } | Response> {
  if (!env.DB) return errorJson(503, '云端数据库尚未绑定');
  const user = await readSessionUser(request, env);
  if (!user) return errorJson(401, '请先登录');
  return { user, db: env.DB };
}

export async function requireAdmin(
  request: Request,
  env: Env,
): Promise<{ user: AuthenticatedUser; db: D1Database } | Response> {
  const auth = await requireUser(request, env);
  if (auth instanceof Response) return auth;
  if (!auth.user.isAdmin) return errorJson(403, '没有管理员权限');
  return auth;
}
