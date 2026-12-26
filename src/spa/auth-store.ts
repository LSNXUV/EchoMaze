import { authFailed, currentUser, displayName, loginWithGoogle, logout, type AppUser } from '../auth';
import { cloudConfigured, probeCloudHealth, type CloudHealth } from '../game/cloud';

export interface AuthState {
  ready: boolean;
  user: AppUser | null;
  health: CloudHealth | null;
  failed: boolean;
}

type AuthListener = (state: AuthState) => void;

class AuthStore {
  private state: AuthState = {
    ready: false,
    user: null,
    health: null,
    failed: authFailed(),
  };
  private readonly listeners = new Set<AuthListener>();
  private refreshPromise: Promise<AuthState> | null = null;

  get snapshot(): AuthState {
    return this.state;
  }

  subscribe(listener: AuthListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  async init(force = false): Promise<AuthState> {
    if (this.state.ready && !force) return this.state;
    if (this.refreshPromise && !force) return this.refreshPromise;

    const run = (async () => {
      const [health, user] = await Promise.all([probeCloudHealth(), currentUser()]);
      if (user) {
        console.info(`[Cloudflare D1] signed in · ${user.id} · ${user.email}`);
      }
      this.state = {
        ready: true,
        user,
        health,
        failed: authFailed() && !user,
      };
      this.emit();
      return this.state;
    })();
    this.refreshPromise = run;
    try {
      return await run;
    } finally {
      if (this.refreshPromise === run) this.refreshPromise = null;
    }
  }

  canShowLogin(): boolean {
    return !this.state.user && cloudConfigured();
  }

  loginHint(): string {
    const { ready, health } = this.state;
    if (!ready) return '使用 Google 账号登录并同步竞技榜成绩';
    if (health && !health.ok) return '后端未连接（本地联调请运行 pnpm run dev:cf）';
    if (health && health.authConfigured === false) return 'Google OAuth 未配置（请配置 .dev.vars 或 Pages 环境变量）';
    return '使用 Google 账号登录并同步竞技榜成绩';
  }

  signIn(): void {
    if (!cloudConfigured()) throw new Error('当前为离线构建，已禁用云端登录');
    const { ready, health } = this.state;
    if (ready && health && !health.ok) {
      throw new Error('后端未连接：本地预览请运行 pnpm run dev:cf 启动云端服务');
    }
    if (ready && health && health.authConfigured === false) {
      throw new Error('Google 登录未配置：请在 .dev.vars 或 Pages 环境变量中配置 OAuth');
    }
    loginWithGoogle();
  }

  async signOut(): Promise<void> {
    await logout();
    this.state = {
      ...this.state,
      ready: true,
      user: null,
      failed: false,
    };
    this.emit();
  }

  statusText(compact = false): string {
    const { user, health, failed, ready } = this.state;
    if (user) return displayName(user);
    if (failed) return compact ? '登录失败' : 'Google 登录失败 · 可离线游玩';
    if (!cloudConfigured()) return compact ? '离线模式' : '离线游玩';
    if (!ready) return compact ? '检查连接…' : '正在连接云端…';
    if (health && !health.ok) return compact ? '云端未连' : '云端未连接 · 离线游玩';
    if (health && health.authConfigured === false) return compact ? '离线模式' : 'Google 登录未配置 · 离线游玩';
    return compact ? '未登录' : '未登录 · 离线游玩';
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this.state);
  }
}

export const authStore = new AuthStore();
