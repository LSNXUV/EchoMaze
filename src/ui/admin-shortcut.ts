import { router } from '../spa/router';

export type ShortcutKey = Pick<
  KeyboardEvent,
  'code' | 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing' | 'repeat'
>;

/** Match the command, not a printable character (Shift may uppercase key). */
export function isAdminShortcut(event: ShortcutKey): boolean {
  return (
    (event.code === 'KeyS' || (!event.code && event.key.toLowerCase() === 's')) &&
    (event.metaKey || event.ctrlKey) &&
    event.shiftKey &&
    !event.altKey &&
    !event.isComposing
  );
}

interface ShortcutOptions {
  beforeOpen?: () => void;
  document?: Document;
  window?: Window;
}

/**
 * Capture before movement listeners; routes inside the SPA to `/admin` without
 * propagating query flags or opener references. Server ACLs remain authoritative.
 */
export function installAdminShortcut(options: ShortcutOptions = {}): () => void {
  const doc = options.document ?? document;
  const handle = (event: KeyboardEvent) => {
    if (!isAdminShortcut(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    const active = router.route.id;
    if (active !== 'game' && active !== 'leaderboard') return;
    options.beforeOpen?.();
    void router.navigate('/admin', { stripSearch: true });
  };
  doc.addEventListener('keydown', handle, true);
  return () => doc.removeEventListener('keydown', handle, true);
}
