import { DIFFICULTY_ORDER, type DifficultyId } from './config';
import { getActiveSettings } from './settings-contract';
import { createMedalArt } from '../ui/medal-art';
import { attachCardTilt } from '../ui/effects';

export interface MedalsState {
  best: Partial<Record<DifficultyId, number>>;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createSvgIcon(kind: 'lock' | 'check', className: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', className);
  if (kind === 'lock') {
    const shackle = document.createElementNS(SVG_NS, 'path');
    shackle.setAttribute('d', 'M5.2 7V5.1a2.8 2.8 0 0 1 5.6 0V7');
    const body = document.createElementNS(SVG_NS, 'rect');
    body.setAttribute('x', '3.4');
    body.setAttribute('y', '7');
    body.setAttribute('width', '9.2');
    body.setAttribute('height', '6.8');
    body.setAttribute('rx', '1.8');
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', '8');
    dot.setAttribute('cy', '10.4');
    dot.setAttribute('r', '0.95');
    dot.setAttribute('class', 'lock-keyhole');
    svg.append(shackle, body, dot);
  } else {
    const mark = document.createElementNS(SVG_NS, 'path');
    mark.setAttribute('d', 'M3.5 8.3 6.6 11.4 12.6 4.7');
    svg.append(mark);
  }
  return svg;
}

function formatMedalBest(seconds: number): string {
  if (seconds >= 60) {
    const m = Math.floor(seconds / 60);
    const s = seconds - m * 60;
    return `最快 ${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
  }
  return `最快 ${seconds.toFixed(1)}s`;
}

let activePlayerId: string | null = null;

function key(): string {
  const settings = getActiveSettings();
  return `echomaze.progress.current.${settings.revision}.${settings.scoreEpoch}.${encodeURIComponent(activePlayerId ?? 'guest')}`;
}

export function setMedalPlayer(playerId: string | null): void {
  activePlayerId = playerId || null;
}

export function loadMedals(): MedalsState {
  try {
    const raw = JSON.parse(localStorage.getItem(key()) ?? '{"best":{}}') as MedalsState;
    const best: MedalsState['best'] = {};
    for (const id of DIFFICULTY_ORDER) {
      if (Number.isFinite(raw.best?.[id]) && raw.best[id]! > 0) best[id] = raw.best[id];
    }
    return { best };
  } catch {
    return { best: {} };
  }
}

/** Authoritative replacement: a deleted score never survives in a local cache. */
export function replaceCloudMedals(bests: MedalsState['best']): MedalsState {
  const best: MedalsState['best'] = {};
  for (const id of DIFFICULTY_ORDER) {
    if (Number.isFinite(bests[id]) && bests[id]! > 0) best[id] = bests[id];
  }
  const state = { best };
  try {
    localStorage.setItem(key(), JSON.stringify(state));
  } catch {
    /* storage unavailable */
  }
  return state;
}

export function saveMedal(difficulty: DifficultyId, time: number): MedalsState {
  const state = loadMedals();
  if (!DIFFICULTY_ORDER.includes(difficulty) || !Number.isFinite(time) || time <= 0) return state;
  const old = state.best[difficulty];
  if (old === undefined || time < old) state.best[difficulty] = time;
  return replaceCloudMedals(state.best);
}

export function medalCount(state: MedalsState): number {
  return DIFFICULTY_ORDER.filter((id) => state.best[id] !== undefined).length;
}

/** Delete old progress storage keys; they are never read or migrated. */
export function clearOldMedalCaches(): void {
  try {
    for (const oldKey of Object.keys(localStorage)) {
      if (oldKey.startsWith('echomaze.medals.')) localStorage.removeItem(oldKey);
    }
  } catch {
    /* storage unavailable */
  }
}

export function renderMedalProgressSummary(
  container: HTMLElement | null,
  state = loadMedals(),
): void {
  if (!container) return;
  container.replaceChildren();

  const pips = document.createElement('span');
  pips.className = 'medal-pips';
  pips.setAttribute('aria-hidden', 'true');
  let count = 0;
  for (const id of DIFFICULTY_ORDER) {
    const earned = state.best[id] !== undefined;
    if (earned) count += 1;
    const pip = document.createElement('span');
    pip.className = `medal-pip tier-${id}${earned ? ' is-earned' : ' is-locked'}`;
    pips.append(pip);
  }

  const text = document.createElement('span');
  text.className = 'medal-progress-count';
  text.textContent = `勋章 ${count} / ${DIFFICULTY_ORDER.length}`;

  container.append(pips, text);
}

export function renderMedalRack(
  container: HTMLElement | null,
  state = loadMedals(),
  selectedDifficulty?: DifficultyId,
): void {
  if (!container) return;
  const activeDifficulties = getActiveSettings().difficulties;
  container.replaceChildren();

  DIFFICULTY_ORDER.forEach((id, index) => {
    const config = activeDifficulties[id];
    const earned = state.best[id] !== undefined;
    const selected = selectedDifficulty === id;

    const card = document.createElement('button');
    card.type = 'button';
    card.className = [
      'stage-card',
      'medal-badge',
      `tier-${id}`,
      earned ? 'is-earned' : 'is-locked',
      selected ? 'is-selected active' : '',
    ]
      .filter(Boolean)
      .join(' ');
    card.dataset.difficulty = id;
    card.dataset.medalTier = id;
    card.dataset.sfx = 'select';
    card.dataset.sfxStep = String(index);
    card.setAttribute('aria-pressed', String(selected));
    card.setAttribute(
      'aria-label',
      earned
        ? `${config.label}，${config.cols}乘${config.rows}，勋章「${config.medal}」已解锁，${formatMedalBest(state.best[id]!)}`
        : `${config.label}，${config.cols}乘${config.rows}，勋章「${config.medal}」未解锁`,
    );
    card.title = earned
      ? `${config.label}（${config.cols}×${config.rows}）· 已解锁「${config.medal}」· ${formatMedalBest(state.best[id]!)}`
      : `${config.label}（${config.cols}×${config.rows}）· 未解锁「${config.medal}」，通关该难度解锁`;

    const head = document.createElement('div');
    head.className = 'stage-card-head';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'stage-title-group';
    const dot = document.createElement('span');
    dot.className = `diff-dot tier-${id}`;
    dot.setAttribute('aria-hidden', 'true');
    const stageName = document.createElement('span');
    stageName.className = 'stage-name';
    stageName.textContent = config.label;
    const gridMeta = document.createElement('span');
    gridMeta.className = 'diff-meta mono';
    gridMeta.textContent = `${config.cols}×${config.rows}`;
    titleGroup.append(dot, stageName, gridMeta);

    const statusPill = document.createElement('span');
    statusPill.className = `unlock-pill ${earned ? 'is-earned' : 'is-locked'}`;
    statusPill.append(createSvgIcon(earned ? 'check' : 'lock', 'unlock-pill-icon'));
    const statusLabel = document.createElement('span');
    statusLabel.textContent = earned ? '已解锁' : '未解锁';
    statusPill.append(statusLabel);

    head.append(titleGroup, statusPill);

    const artWrap = document.createElement('div');
    artWrap.className = `medal-art-wrap medal-socket ${earned ? 'is-earned' : 'is-locked'}`;

    const aura = document.createElement('span');
    aura.className = 'medal-socket-aura';
    aura.setAttribute('aria-hidden', 'true');
    const sheen = document.createElement('span');
    sheen.className = 'medal-socket-sheen';
    sheen.setAttribute('aria-hidden', 'true');
    const seal = document.createElement('span');
    seal.className = `medal-seal ${earned ? 'is-earned' : 'is-locked'}`;
    seal.setAttribute('aria-hidden', 'true');
    seal.append(createSvgIcon(earned ? 'check' : 'lock', 'medal-seal-icon'));

    artWrap.append(aura, sheen, createMedalArt(id, earned), seal);

    const meta = document.createElement('div');
    meta.className = 'medal-meta';
    const label = document.createElement('span');
    label.className = 'medal-label';
    label.textContent = config.medal;
    const progress = document.createElement('span');
    progress.className = `medal-progress${earned ? ' mono' : ''}`;
    progress.textContent = earned ? formatMedalBest(state.best[id]!) : '通关解锁';
    meta.append(label, progress);

    card.append(head, artWrap, meta);
    attachCardTilt(card);
    container.append(card);
  });
}
