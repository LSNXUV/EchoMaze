import './styles.css';
import type { EchoMazeGame, GameState } from './game/EchoMazeGame';
import { probeCloudHealth } from './game/cloud';
import { router, type RouteId, type RouteMatch } from './spa/router';
import { authStore } from './spa/auth-store';
import { installAdminShortcut } from './ui/admin-shortcut';
import { AmbientSonarBackdrop } from './ui/ambient-sonar';
import { isAudioMuted, onAudioMuteChange, setAudioMuted } from './ui/sound-state';
import { showUiNotice } from './ui/effects';
import { installDelegatedUiAudio, uiAudio } from './ui/ui-audio';
import { mountLeaderboardView } from './views/leaderboard-view';
import { mountPrivacyView, mountTermsView, type MountedView } from './views/legal-views';

void probeCloudHealth();

const gameLayer = document.getElementById('game-layer') as HTMLElement;
const pageLayer = document.getElementById('page-layer') as HTMLElement;
const ambientCanvas = document.getElementById('ambient-sonar') as HTMLCanvasElement | null;
const ambient = ambientCanvas ? new AmbientSonarBackdrop(ambientCanvas) : null;

let gameInstance: EchoMazeGame | null = null;
let gameBootPromise: Promise<EchoMazeGame> | null = null;
let currentPageView: MountedView | null = null;
let routeSequence = 0;

/**
 * Dynamically imports and instantiates Three.js EchoMazeGame ONLY when `/` is visited.
 * Standalone views (/leaderboard, /admin, /privacy, /terms) never load Three.js.
 */
async function ensureGame(): Promise<EchoMazeGame> {
  if (gameInstance) return gameInstance;
  if (gameBootPromise) return gameBootPromise;

  gameBootPromise = (async () => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas');
    if (!canvas) throw new Error('Canvas not found');
    const { EchoMazeGame: GameCtor } = await import('./game/EchoMazeGame');
    const game = new GameCtor(canvas, {
      onStateChange: (state) => syncAmbientForGameState(state),
      onPulse: () => {},
    });
    game.start();
    gameInstance = game;
    exposeGameHooks(game);
    syncAmbientForGameState(game.currentState);
    return game;
  })();

  try {
    return await gameBootPromise;
  } finally {
    gameBootPromise = null;
  }
}

function syncAmbientForGameState(state: GameState): void {
  const inActiveRun = router.route.id === 'game' && (state === 'playing' || state === 'jumpscare');
  // #game-canvas (z-index: 10, opaque) completely covers #ambient-sonar (z-index: 1) on the `/` route,
  // so keep the 2D ambient canvas active only on standalone SPA views where it is actually visible.
  ambient?.setActive(router.route.id !== 'game');
  uiAudio.setSuppressed(inActiveRun);
}

function exposeGameHooks(game: EchoMazeGame): void {
  const surface = window as unknown as Record<string, unknown>;
  const testing = new URLSearchParams(location.search).get('test') === '1';
  surface.__echoMaze = testing ? game : { debugState: () => game.debugState() };
  if (testing) {
    surface.__THREE_GAME_TEST_HOOKS__ = {
      setState: async (name: string) => {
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
}

function wireMenuChrome(): () => void {
  const accountName = document.getElementById('account-name');
  const accountLogin = document.getElementById('account-login') as HTMLButtonElement | null;
  const accountLogout = document.getElementById('account-logout') as HTMLButtonElement | null;
  const authDot = document.getElementById('menu-auth-dot');
  const readyDot = document.getElementById('menu-ready-dot');
  const menuAudioBtn = document.getElementById('menu-audio-toggle') as HTMLButtonElement | null;

  const syncMuteButton = (muted: boolean) => {
    if (!menuAudioBtn) return;
    menuAudioBtn.classList.toggle('is-muted', muted);
    menuAudioBtn.setAttribute('aria-pressed', String(muted));
    menuAudioBtn.title = muted ? '声音已关闭（按 M 开启）' : '声音开启（按 M 静音）';
  };
  syncMuteButton(isAudioMuted());
  const unsubMute = onAudioMuteChange(syncMuteButton);

  const onMenuAudioClick = () => {
    setAudioMuted(!isAudioMuted());
  };
  menuAudioBtn?.addEventListener('click', onMenuAudioClick);

  const unsubAuth = authStore.subscribe((state) => {
    if (accountName) accountName.textContent = authStore.statusText(true);
    authDot?.classList.toggle('is-online', Boolean(state.user));
    readyDot?.classList.toggle('is-online', Boolean(state.health?.ok || state.user));
    if (accountLogin) {
      accountLogin.hidden = !authStore.canShowLogin();
      accountLogin.title = authStore.loginHint();
    }
    if (accountLogout) accountLogout.hidden = !state.user;
  });

  const onLogin = () => {
    try {
      authStore.signIn();
    } catch (error) {
      showUiNotice((error as Error).message, 'warn');
      uiAudio.play('error');
    }
  };
  const onLogout = () => {
    void authStore.signOut().then(() => {
      gameInstance?.refreshAuthAndBoard();
    });
  };
  accountLogin?.addEventListener('click', onLogin);
  accountLogout?.addEventListener('click', onLogout);

  // Global M shortcut when Three.js game isn't instantiated yet (standalone views)
  const onGlobalKey = (event: KeyboardEvent) => {
    if (gameInstance) return; // EchoMazeGame handles KeyM once mounted
    if (event.code !== 'KeyM' || event.repeat) return;
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    setAudioMuted(!isAudioMuted());
  };
  document.addEventListener('keydown', onGlobalKey);

  // Emit subtle ambient sonar wave on standalone view primary clicks
  const onAmbientPulse = (event: MouseEvent) => {
    if (router.route.id === 'game') return;
    const target = event.target instanceof Element ? event.target.closest('button, a[href]') : null;
    if (!target) return;
    ambient?.emitWave(event.clientX, event.clientY, target.matches('.btn-primary'));
  };
  document.addEventListener('click', onAmbientPulse, { passive: true });

  void authStore.init();

  return () => {
    unsubMute();
    unsubAuth();
    menuAudioBtn?.removeEventListener('click', onMenuAudioClick);
    accountLogin?.removeEventListener('click', onLogin);
    accountLogout?.removeEventListener('click', onLogout);
    document.removeEventListener('keydown', onGlobalKey);
    document.removeEventListener('click', onAmbientPulse);
  };
}

function animateLayerEnter(layer: HTMLElement): void {
  layer.classList.remove('view-entering');
  void layer.offsetWidth;
  layer.classList.add('view-entering');
}

async function mountRoute(route: RouteMatch, previous: RouteMatch | null): Promise<void> {
  const seq = ++routeSequence;
  const routeId: RouteId = route.id;

  if (previous && previous.id !== routeId) {
    if (!uiAudio.recentlyPlayed(60)) {
      uiAudio.play(routeId === 'game' ? 'back' : 'navigate');
    }
    ambient?.emitWave(undefined, undefined, routeId === 'leaderboard');
  }

  document.documentElement.dataset.route = routeId;

  if (routeId === 'game') {
    if (currentPageView) {
      currentPageView.dispose();
      currentPageView = null;
    }
    pageLayer.hidden = true;
    gameLayer.hidden = false;
    document.title = '回声迷宫 · Echo Maze';
    animateLayerEnter(gameLayer);

    const game = await ensureGame();
    if (seq !== routeSequence) return;
    game.setRouteActive(true);
    syncAmbientForGameState(game.currentState);
    return;
  }

  // Non-game standalone route: suspend WebGL game loop if it was previously mounted,
  // never instantiate Three.js if landing directly here.
  if (gameInstance) {
    gameInstance.setRouteActive(false);
  }
  gameLayer.hidden = true;

  if (currentPageView) {
    currentPageView.dispose();
    currentPageView = null;
  }

  pageLayer.hidden = false;
  pageLayer.scrollTop = 0;
  window.scrollTo(0, 0);
  ambient?.setActive(true);
  uiAudio.setSuppressed(false);

  switch (routeId) {
    case 'leaderboard':
      currentPageView = mountLeaderboardView(pageLayer);
      break;
    case 'privacy':
      currentPageView = mountPrivacyView(pageLayer);
      break;
    case 'terms':
      currentPageView = mountTermsView(pageLayer);
      break;
    case 'admin': {
      pageLayer.innerHTML =
        '<div class="page-shell loading-shell"><div class="glass-card loading-card mono">正在加载管理后台…</div></div>';
      const { mountAdminView } = await import('./views/admin-view');
      if (seq !== routeSequence) return;
      currentPageView = mountAdminView(pageLayer);
      break;
    }
  }

  animateLayerEnter(pageLayer);
}

const removeUiAudio = installDelegatedUiAudio();
const removeMenuChrome = wireMenuChrome();
const removeRouter = router.install();
const removeAdminShortcut = installAdminShortcut({
  beforeOpen: () => gameInstance?.prepareForAdminNavigation(),
});
const unsubRoute = router.subscribe((next, prev) => {
  void mountRoute(next, prev);
});

void mountRoute(router.route, null);

// Dev-only HMR teardown
const hot = (import.meta as ImportMeta & { hot?: { dispose(cb: () => void): void } }).hot;
if (hot) {
  hot.dispose(() => {
    unsubRoute();
    removeRouter();
    removeAdminShortcut();
    removeMenuChrome();
    removeUiAudio();
    currentPageView?.dispose();
    ambient?.dispose();
    gameInstance?.dispose();
  });
}
