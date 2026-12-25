import { uiAudio } from './ui-audio';

/**
 * Triggers a crisp sonar ripple burst inside a clickable surface.
 */
export function triggerRipple(target: HTMLElement, clientX?: number, clientY?: number): void {
  const rect = target.getBoundingClientRect();
  const x = clientX !== undefined ? clientX - rect.left : rect.width / 2;
  const y = clientY !== undefined ? clientY - rect.top : rect.height / 2;
  const ripple = document.createElement('span');
  ripple.className = 'sonar-ripple';
  ripple.style.left = `${x}px`;
  ripple.style.top = `${y}px`;
  const size = Math.max(rect.width, rect.height) * 2.1;
  ripple.style.width = `${size}px`;
  ripple.style.height = `${size}px`;
  target.appendChild(ripple);
  ripple.addEventListener('animationend', () => ripple.remove(), { once: true });
}

/**
 * Installs subtle 3D perspective tilt + specular light tracking on interactive medal cards.
 */
export function attachCardTilt(card: HTMLElement): void {
  const onMove = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    const rect = card.getBoundingClientRect();
    const nx = (event.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
    const ny = (event.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
    card.style.setProperty('--tilt-x', `${(-ny * 10).toFixed(2)}deg`);
    card.style.setProperty('--tilt-y', `${(nx * 10).toFixed(2)}deg`);
    card.style.setProperty('--glow-x', `${((nx + 0.5) * 100).toFixed(1)}%`);
    card.style.setProperty('--glow-y', `${((ny + 0.5) * 100).toFixed(1)}%`);
  };
  const onLeave = () => {
    card.style.setProperty('--tilt-x', '0deg');
    card.style.setProperty('--tilt-y', '0deg');
  };
  card.addEventListener('pointermove', onMove, { passive: true });
  card.addEventListener('pointerleave', onLeave, { passive: true });
}

/**
 * Smoothly rolls a numeric score counter from 0 up to the target value.
 */
export function animateScoreCounter(
  element: HTMLElement | null,
  target: number,
  durationMs = 780,
): () => void {
  if (!element) return () => {};
  if (!Number.isFinite(target) || target <= 0) {
    element.textContent = Number.isFinite(target) ? target.toLocaleString('zh-CN') : '—';
    return () => {};
  }
  let raf = 0;
  let lastTick = 0;
  const start = performance.now();
  const step = (now: number) => {
    const t = Math.min(1, (now - start) / durationMs);
    const eased = 1 - Math.pow(1 - t, 3.2);
    const current = Math.round(target * eased);
    element.textContent = current.toLocaleString('zh-CN');
    if (t < 0.92 && now - lastTick > 78) {
      lastTick = now;
      uiAudio.play('victoryTick', Math.min(6, Math.floor(t * 7)));
    }
    if (t < 1) {
      raf = requestAnimationFrame(step);
    } else {
      element.textContent = target.toLocaleString('zh-CN');
    }
  };
  raf = requestAnimationFrame(step);
  return () => {
    if (raf) cancelAnimationFrame(raf);
  };
}

/**
 * Positions a gliding active indicator element inside a segmented control / tab bar.
 */
export function syncSegmentedIndicator(
  container: HTMLElement | null,
  activeItem: HTMLElement | null,
): void {
  if (!container || !activeItem) return;
  let pill = container.querySelector<HTMLElement>(':scope > .segmented-indicator');
  if (!pill) {
    pill = document.createElement('span');
    pill.className = 'segmented-indicator';
    pill.setAttribute('aria-hidden', 'true');
    container.prepend(pill);
  }
  const parentRect = container.getBoundingClientRect();
  const itemRect = activeItem.getBoundingClientRect();
  if (parentRect.width === 0 || itemRect.width === 0) return;
  pill.style.width = `${itemRect.width}px`;
  pill.style.height = `${itemRect.height}px`;
  pill.style.transform = `translate3d(${itemRect.left - parentRect.left}px, ${itemRect.top - parentRect.top}px, 0)`;
  pill.style.opacity = '1';
}

let noticeTimer = 0;

/**
 * Displays a brief floating status toast at the top of the viewport without shifting layout.
 */
export function showUiNotice(message: string, tone: 'info' | 'warn' = 'info'): void {
  let toast = document.getElementById('ui-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'ui-toast';
    toast.className = 'ui-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.append(toast);
  }
  toast.textContent = message;
  toast.dataset.tone = tone;
  toast.classList.remove('is-visible');
  void toast.offsetWidth;
  toast.classList.add('is-visible');
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => {
    toast?.classList.remove('is-visible');
  }, 3800);
}
