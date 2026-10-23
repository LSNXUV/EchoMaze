import { Account, OAuthProvider, type Models } from 'appwrite';
import { cloudClient, cloudConfigured } from './game/cloud';

export type AppUser = Models.User<Models.Preferences>;

/** Silent session probe. Returns null for signed-out users and unconfigured deployments. */
export async function currentUser(): Promise<AppUser | null> {
  if (!cloudConfigured()) return null;
  try {
    return await new Account(cloudClient()).get();
  } catch {
    return null;
  }
}

export function loginWithGoogle(): void {
  if (!cloudConfigured()) throw new Error('尚未配置 Appwrite 项目');
  const page = `${location.origin}${location.pathname}`;
  new Account(cloudClient()).createOAuth2Session({
    provider: OAuthProvider.Google,
    success: page,
    failure: `${page}?auth=failed`,
  });
}

export async function logout(): Promise<void> {
  if (!cloudConfigured()) return;
  try {
    await new Account(cloudClient()).deleteSession({ sessionId: 'current' });
  } catch {
    // Already signed out or the session expired.
  }
}

export function displayName(user: AppUser): string {
  return user.name || user.email.split('@')[0] || '玩家';
}

export function authFailed(): boolean {
  return new URLSearchParams(location.search).get('auth') === 'failed';
}
