export interface CloudUser {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
}

export interface CloudHealth {
  ok: boolean;
  configured: boolean;
  backend?: string;
  authConfigured?: boolean;
}

export class CloudApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'CloudApiError';
  }
}

const env = import.meta.env ?? {};
const apiBase = (env.VITE_API_BASE ?? '').trim().replace(/\/+$/, '');
const explicitlyDisabled =
  env.VITE_CLOUD_ENABLED === 'false' ||
  env.VITE_CLOUD_ENABLED === '0' ||
  apiBase.toLowerCase() === 'offline';

/** Explicit offline mode keeps the game completely offline without sending cloud requests. */
export function cloudConfigured(): boolean {
  return !explicitlyDisabled;
}

export function apiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return apiBase ? `${apiBase}${normalized}` : normalized;
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!cloudConfigured()) {
    throw new CloudApiError(503, '云端服务已禁用');
  }
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(apiUrl(path), {
    ...init,
    credentials: 'same-origin',
    headers,
  });

  const contentType = response.headers.get('Content-Type') ?? '';
  const isJson = contentType.toLowerCase().includes('application/json');
  let payload: unknown = null;
  if (isJson) {
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const message =
      payload && typeof payload === 'object' && 'error' in payload && typeof (payload as { error?: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `请求失败 (${response.status})`;
    throw new CloudApiError(response.status, message);
  }
  if (!isJson) {
    throw new CloudApiError(503, '云端接口不可用');
  }
  return payload as T;
}

let healthPromise: Promise<CloudHealth> | null = null;

/** Runs at most once per page load so connectivity and D1 setup can be detected cleanly. */
export function probeCloudHealth(): Promise<CloudHealth> {
  if (!cloudConfigured()) {
    return Promise.resolve({ ok: false, configured: false });
  }
  if (!healthPromise) {
    healthPromise = apiFetch<CloudHealth>('/api/health')
      .then((health) => {
        if (health.ok) {
          console.info(`[Cloudflare D1] connected · auth=${health.authConfigured ? 'ready' : 'unconfigured'}`);
        } else {
          console.warn('[Cloudflare D1] backend unconfigured');
        }
        return health;
      })
      .catch((error: unknown) => {
        console.warn('[Cloudflare D1] health check failed', error);
        return { ok: false, configured: false };
      });
  }
  return healthPromise;
}

export async function pingCloud(): Promise<boolean> {
  return (await probeCloudHealth()).ok;
}

/**
 * Administrator privilege is enforced server-side in Cloudflare Pages Functions.
 * Client-side checks are for honest UX only.
 */
export function isAdministrator(user: Pick<CloudUser, 'isAdmin'> | null): boolean {
  return Boolean(user?.isAdmin);
}

export async function readAccount(): Promise<CloudUser> {
  const data = await apiFetch<{ user: CloudUser | null }>('/api/auth/me');
  if (!data.user) {
    throw new CloudApiError(401, '未登录');
  }
  return data.user;
}
