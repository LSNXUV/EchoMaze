import { apiFetch, apiUrl, cloudConfigured, type CloudUser } from './game/cloud';

export type AppUser = CloudUser;

/** Silent session probe. Returns null for signed-out users and offline deployments. */
export async function currentUser(): Promise<AppUser | null> {
  if (!cloudConfigured()) return null;
  try {
    const data = await apiFetch<{ user: AppUser | null }>('/api/auth/me');
    return data.user ?? null;
  } catch {
    return null;
  }
}

export function loginWithGoogle(): void {
  if (!cloudConfigured()) throw new Error('尚未启用云端后端');
  const next = encodeURIComponent(location.pathname || '/');
  location.assign(apiUrl(`/api/auth/login?next=${next}`));
}

export async function logout(): Promise<void> {
  if (!cloudConfigured()) return;
  try {
    await apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  } catch {
    // Already signed out or backend unavailable.
  }
}

export function displayName(user: AppUser): string {
  return user.name || user.email.split('@')[0] || '玩家';
}

export function authFailed(): boolean {
  return new URLSearchParams(location.search).get('auth') === 'failed';
}
