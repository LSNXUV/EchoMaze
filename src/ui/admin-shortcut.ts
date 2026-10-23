export type ShortcutKey = Pick<KeyboardEvent,
  'code' | 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'isComposing' | 'repeat'>;

/** Match the command, not a printable character (Shift may uppercase key). */
export function isAdminShortcut(event: ShortcutKey): boolean {
  return (event.code === 'KeyS' || (!event.code && event.key.toLowerCase() === 's')) &&
    (event.metaKey || event.ctrlKey) && event.shiftKey && !event.altKey && !event.isComposing;
}

interface ShortcutOptions {
  beforeOpen?: () => void;
  document?: Document;
  window?: Window;
}

/** Capture before movement listeners; the destination still enforces its own ACL. */
export function installAdminShortcut(options: ShortcutOptions = {}): () => void {
  const doc = options.document ?? document;
  const win = options.window ?? window;
  const handle = (event: KeyboardEvent) => {
    if (!isAdminShortcut(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.repeat) return;
    const destination = new URL('./admin.html', win.location.href);
    if (win.location.pathname === destination.pathname) return;
    options.beforeOpen?.();
    // A synchronous key gesture preserves popup activation. Never include test
    // query flags, authentication material, or an opener connection.
    win.open(destination.href, '_blank', 'noopener,noreferrer');
  };
  doc.addEventListener('keydown', handle, true);
  return () => doc.removeEventListener('keydown', handle, true);
}
