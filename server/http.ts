import type { Env } from './env';

export function json(data: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(data), { status, headers });
}

export function errorJson(status: number, message: string, extra?: Record<string, unknown>): Response {
  return json({ error: message, ...extra }, status);
}

export function isSecureRequest(request: Request): boolean {
  const proto = request.headers.get('X-Forwarded-Proto');
  if (proto) return proto.split(',')[0].trim().toLowerCase() === 'https';
  try {
    return new URL(request.url).protocol === 'https:';
  } catch {
    return true;
  }
}

export function publicOrigin(request: Request, env: Env): string {
  const configured = env.APP_ORIGIN?.trim().replace(/\/+$/, '');
  if (configured) return configured;
  return new URL(request.url).origin;
}

export function parseCookies(request: Request): Record<string, string> {
  const header = request.headers.get('Cookie');
  if (!header) return {};
  const result: Record<string, string> = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(raw);
    } catch {
      result[key] = raw;
    }
  }
  return result;
}

export interface CookieOptions {
  maxAge?: number;
  secure?: boolean;
  sameSite?: 'Lax' | 'Strict' | 'None';
  httpOnly?: boolean;
  path?: string;
}

export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path ?? '/'}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${options.sameSite ?? 'Lax'}`);
  if (options.secure) parts.push('Secure');
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  return parts.join('; ');
}

export function assertSameOrigin(request: Request): Response | null {
  const fetchSite = request.headers.get('Sec-Fetch-Site')?.toLowerCase();
  if (fetchSite === 'cross-site') {
    return errorJson(403, '禁止跨站请求');
  }
  const origin = request.headers.get('Origin');
  if (origin) {
    const expected = new URL(request.url).origin;
    if (origin !== expected) {
      return errorJson(403, '请求来源不匹配');
    }
  }
  return null;
}

export function safeNextPath(raw: string | null | undefined): string {
  if (!raw) return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return '/';
  try {
    const parsed = new URL(trimmed, 'https://echomaze.invalid');
    if (parsed.origin !== 'https://echomaze.invalid') return '/';
    if (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/')) return '/';
    return parsed.pathname;
  } catch {
    return '/';
  }
}

export async function readJsonBody<T>(request: Request): Promise<T | null> {
  try {
    return (await request.json()) as T;
  } catch {
    return null;
  }
}
