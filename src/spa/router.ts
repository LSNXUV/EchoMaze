/**
 * Clean-URL Single-Page Application router using the History API.
 * Eliminates all `.html` page navigations and redirects legacy `.html` paths cleanly.
 */

export type RouteId = 'game' | 'leaderboard' | 'admin' | 'privacy' | 'terms';

export interface RouteMatch {
  id: RouteId;
  path: string;
  search: string;
  hash: string;
}

export interface NavigateOptions {
  replace?: boolean;
  stripSearch?: boolean;
  silent?: boolean;
}

type RouteListener = (next: RouteMatch, previous: RouteMatch | null) => void;
type LeaveGuard = (from: RouteMatch, to: RouteMatch) => boolean | Promise<boolean>;

const CLEAN_PATHS: Record<RouteId, string> = {
  game: '/',
  leaderboard: '/leaderboard',
  admin: '/admin',
  privacy: '/privacy',
  terms: '/terms',
};

const LEGACY_REDIRECTS: Record<string, RouteId> = {
  '/index.html': 'game',
  '/leaderboard.html': 'leaderboard',
  '/admin.html': 'admin',
  '/privacy.html': 'privacy',
  '/terms.html': 'terms',
};

export function resolvePath(pathname: string): { id: RouteId; canonical: string; wasLegacy: boolean } {
  const trimmed = pathname.replace(/\/+$/, '') || '/';
  const lower = trimmed.toLowerCase();
  if (lower in LEGACY_REDIRECTS) {
    const id = LEGACY_REDIRECTS[lower];
    return { id, canonical: CLEAN_PATHS[id], wasLegacy: true };
  }
  switch (lower) {
    case '/':
      return { id: 'game', canonical: '/', wasLegacy: pathname !== '/' };
    case '/leaderboard':
      return { id: 'leaderboard', canonical: '/leaderboard', wasLegacy: pathname !== '/leaderboard' };
    case '/admin':
      return { id: 'admin', canonical: '/admin', wasLegacy: pathname !== '/admin' };
    case '/privacy':
      return { id: 'privacy', canonical: '/privacy', wasLegacy: pathname !== '/privacy' };
    case '/terms':
      return { id: 'terms', canonical: '/terms', wasLegacy: pathname !== '/terms' };
    default:
      return { id: 'game', canonical: '/', wasLegacy: true };
  }
}

class SpaRouter {
  private current: RouteMatch;
  private readonly listeners = new Set<RouteListener>();
  private readonly guards = new Set<LeaveGuard>();
  private navigating = false;

  constructor() {
    const resolved = resolvePath(window.location.pathname);
    if (resolved.wasLegacy) {
      const nextUrl = `${resolved.canonical}${window.location.search}${window.location.hash}`;
      window.history.replaceState(null, '', nextUrl);
    }
    this.current = {
      id: resolved.id,
      path: resolved.canonical,
      search: window.location.search,
      hash: window.location.hash,
    };
  }

  get route(): RouteMatch {
    return this.current;
  }

  subscribe(listener: RouteListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  addGuard(guard: LeaveGuard): () => void {
    this.guards.add(guard);
    return () => this.guards.delete(guard);
  }

  async navigate(targetHref: string, options: NavigateOptions = {}): Promise<boolean> {
    if (this.navigating) return false;
    let url: URL;
    try {
      url = new URL(targetHref, window.location.origin);
    } catch {
      return false;
    }
    if (url.origin !== window.location.origin) {
      window.location.assign(url.href);
      return false;
    }
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      window.location.assign(url.href);
      return false;
    }

    const resolved = resolvePath(url.pathname);
    const search = options.stripSearch ? '' : url.search;
    const hash = url.hash;
    const next: RouteMatch = {
      id: resolved.id,
      path: resolved.canonical,
      search,
      hash,
    };

    if (
      next.id === this.current.id &&
      next.path === this.current.path &&
      next.search === this.current.search &&
      next.hash === this.current.hash
    ) {
      return true;
    }

    this.navigating = true;
    try {
      for (const guard of this.guards) {
        const allow = await guard(this.current, next);
        if (!allow) return false;
      }
      const prev = this.current;
      this.current = next;
      const nextUrl = `${next.path}${next.search}${next.hash}`;
      if (options.replace) {
        window.history.replaceState(null, '', nextUrl);
      } else {
        window.history.pushState(null, '', nextUrl);
      }
      this.emit(next, prev);
      return true;
    } finally {
      this.navigating = false;
    }
  }

  install(): () => void {
    const onPopState = async () => {
      const resolved = resolvePath(window.location.pathname);
      const next: RouteMatch = {
        id: resolved.id,
        path: resolved.canonical,
        search: window.location.search,
        hash: window.location.hash,
      };
      if (resolved.wasLegacy) {
        window.history.replaceState(null, '', `${next.path}${next.search}${next.hash}`);
      }
      for (const guard of this.guards) {
        const allow = await guard(this.current, next);
        if (!allow) {
          // Restore previous URL when leave guard declines back navigation.
          window.history.pushState(null, '', `${this.current.path}${this.current.search}${this.current.hash}`);
          return;
        }
      }
      const prev = this.current;
      this.current = next;
      this.emit(next, prev);
    };

    const onClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!anchor) return;
      if (anchor.hasAttribute('download')) return;
      const targetAttr = anchor.getAttribute('target');
      if (targetAttr && targetAttr !== '_self') return;
      const rawHref = anchor.getAttribute('href');
      if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('mailto:') || rawHref.startsWith('tel:')) return;

      let parsed: URL;
      try {
        parsed = new URL(anchor.href, window.location.origin);
      } catch {
        return;
      }
      if (parsed.origin !== window.location.origin) return;
      if (parsed.pathname === '/api' || parsed.pathname.startsWith('/api/')) return;
      if (parsed.pathname === '/google4c3cd9dff80270a5.html') return;

      event.preventDefault();
      void this.navigate(`${parsed.pathname}${parsed.search}${parsed.hash}`);
    };

    window.addEventListener('popstate', onPopState);
    document.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('popstate', onPopState);
      document.removeEventListener('click', onClick);
    };
  }

  private emit(next: RouteMatch, prev: RouteMatch | null): void {
    for (const listener of this.listeners) {
      listener(next, prev);
    }
  }
}

export const router = new SpaRouter();
