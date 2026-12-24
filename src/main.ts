import './styles.css';
import { EchoMazeGame } from './game/EchoMazeGame';
import { installAdminShortcut } from './ui/admin-shortcut';
import { authFailed, currentUser, displayName, loginWithGoogle, logout } from './auth';
import { probeCloudHealth } from './game/cloud';

void probeCloudHealth();

const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas');
if (!canvas) throw new Error('Canvas not found');

const game = new EchoMazeGame(canvas);
const removeAdminShortcut = installAdminShortcut({ beforeOpen: () => game.prepareForAdminNavigation() });
game.start();

const accountName = document.getElementById('account-name');
const accountLogin = document.getElementById('account-login') as HTMLButtonElement | null;
const accountLogout = document.getElementById('account-logout') as HTMLButtonElement | null;
if (accountName && accountLogin && accountLogout) {
  let signedIn = false;
  void probeCloudHealth().then((health) => {
    if (signedIn) return;
    if (!health.ok) accountName.textContent = '云端未连接 · 离线游玩';
    else if (health.authConfigured === false) accountName.textContent = 'Google 登录未配置 · 离线游玩';
  });
  if (authFailed()) accountName.textContent = 'Google 登录失败 · 可离线游玩';
  void currentUser().then((user) => {
    if (!user) return;
    signedIn = true;
    console.info(`[Cloudflare D1] signed in · ${user.id} · ${user.email}`);
    accountName.textContent = displayName(user);
    accountLogin.hidden = true;
    accountLogout.hidden = false;
  });
  accountLogin.addEventListener('click', () => {
    try { loginWithGoogle(); } catch (error) { accountName.textContent = (error as Error).message; }
  });
  accountLogout.addEventListener('click', () => { void logout().then(() => location.reload()); });
}

const surface = window as unknown as Record<string, unknown>;
const testing = new URLSearchParams(location.search).get('test') === '1';
surface.__echoMaze = testing ? game : { debugState: () => game.debugState() };
if (testing) {
  surface.__THREE_GAME_TEST_HOOKS__ = {
    setState: async (name: string) => {
      // Freeze before any async state/model setup; rendering remains live.
      game.setPausedForScreenshot(true);
      await game.setState(name);
      const g = game as unknown as { hunters: Array<{ modelReady: Promise<void> }> };
      await Promise.all(g.hunters.map((hunter) => hunter.modelReady));
      return { state: name };
    },
    setPausedForScreenshot: (paused: boolean) => game.setPausedForScreenshot(paused),
    setReducedMotion: (reduced: boolean) => game.setReducedMotion(reduced),
    hideDebugUi: () => game.hideDebugUi(),
    seed: (value: number) => game.seedLevel(value),
    ready: true,
  };
}

// Keep the dev-only HMR teardown without requiring vite/client types at build time.
const hot = (import.meta as ImportMeta & { hot?: { dispose(cb: () => void): void } }).hot;
if (hot) {
  hot.dispose(() => {
    removeAdminShortcut();
    game.dispose();
  });
}
