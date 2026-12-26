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

export function renderStageSelector(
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

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = [
      'stage-option',
      `tier-${id}`,
      earned ? 'is-cleared' : '',
      selected ? 'is-selected active' : '',
    ]
      .filter(Boolean)
      .join(' ');
    btn.dataset.difficulty = id;
    btn.dataset.sfx = 'select';
    btn.dataset.sfxStep = String(index);
    btn.setAttribute('aria-pressed', String(selected));
    btn.setAttribute(
      'aria-label',
      `${config.label}难度，${config.cols}乘${config.rows}迷宫，${config.hunters}名猎手${earned ? '，已通关' : ''}`,
    );
    btn.title = `${config.label}（${config.cols}×${config.rows} · ${config.hunters} 猎手）${earned ? ' · 已通关' : ''}`;

    const head = document.createElement('div');
    head.className = 'stage-option-head';

    const titleGroup = document.createElement('span');
    titleGroup.className = 'stage-option-title';
    const dot = document.createElement('span');
    dot.className = `diff-dot tier-${id}`;
    dot.setAttribute('aria-hidden', 'true');
    const name = document.createElement('span');
    name.className = 'stage-option-name';
    name.textContent = config.label;
    titleGroup.append(dot, name);
    head.append(titleGroup);

    if (earned) {
      const cleared = document.createElement('span');
      cleared.className = 'stage-cleared-badge';
      cleared.title = '已通关该难度';
      cleared.setAttribute('aria-hidden', 'true');
      cleared.append(createSvgIcon('check', 'stage-cleared-icon'));
      head.append(cleared);
    }

    const specs = document.createElement('div');
    specs.className = 'stage-option-specs mono';
    const grid = document.createElement('span');
    grid.className = 'diff-meta';
    grid.textContent = `${config.cols}×${config.rows}`;
    const sep = document.createElement('span');
    sep.className = 'stage-spec-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '·';
    const hunters = document.createElement('span');
    hunters.className = 'stage-hunter-meta';
    hunters.textContent = `${config.hunters} 猎手`;
    specs.append(grid, sep, hunters);

    btn.append(head, specs);
    container.append(btn);
  });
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
    const linked = selectedDifficulty === id;

    const slot = document.createElement('button');
    slot.type = 'button';
    slot.className = [
      'medal-slot',
      'medal-badge',
      `tier-${id}`,
      earned ? 'is-earned' : 'is-locked',
      linked ? 'is-linked' : '',
    ]
      .filter(Boolean)
      .join(' ');
    slot.dataset.medalTier = id;
    slot.dataset.sfx = 'select';
    slot.dataset.sfxStep = String(index);
    slot.setAttribute(
      'aria-label',
      earned
        ? `勋章「${config.medal}」，${config.label}难度已解锁，${formatMedalBest(state.best[id]!)}，点击切换到${config.label}难度`
        : `勋章「${config.medal}」，${config.label}难度未解锁，点击切换到${config.label}难度`,
    );
    slot.title = earned
      ? `「${config.medal}」· ${config.label}已解锁（${formatMedalBest(state.best[id]!)}）· 点击切换至该难度`
      : `「${config.medal}」· 通关${config.label}难度解锁 · 点击切换至该难度`;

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

    const info = document.createElement('div');
    info.className = 'medal-slot-info';

    const kicker = document.createElement('span');
    kicker.className = 'medal-tier-kicker';
    kicker.textContent = config.label;

    const label = document.createElement('span');
    label.className = 'medal-label';
    label.textContent = config.medal;

    const progress = document.createElement('span');
    progress.className = `medal-progress${earned ? ' mono' : ''}`;
    progress.textContent = earned ? formatMedalBest(state.best[id]!) : '未解锁';

    info.append(kicker, label, progress);

    slot.append(artWrap, info);
    attachCardTilt(slot);
    container.append(slot);
  });
}
