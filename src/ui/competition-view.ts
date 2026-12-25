import { DIFFICULTIES, type DifficultyId } from '../game/config';
import type { CompetitionSnapshot } from '../game/competition';
import type { MedalsState as MedalRecord } from '../game/medals';
import { type RunResult } from '../game/scoring';

export function formatTimeMs(value: number | null | undefined): string {
  if (value == null) return '未上榜';
  const ms = Math.round(value);
  return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

export function formatNumber(value: number | null | undefined): string {
  return value == null ? '未上榜' : value.toLocaleString('zh-CN');
}

function rankText(value: number | null | undefined): string {
  return value == null ? '' : `#${value}`;
}

function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text: string,
  className = '',
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}

function pair(label: string, value: string, tone = ''): HTMLElement {
  const row = node('div', '', `personal-pair${tone ? ` ${tone}` : ''}`);
  row.append(node('span', label), node('strong', value, 'mono'));
  return row;
}

/** Compact single-row telemetry strip for the simplified homepage dock. */
export function renderPersonalSummary(
  container: HTMLElement | null,
  snapshot: CompetitionSnapshot | null,
  selected: DifficultyId,
  offlineRecord?: MedalRecord,
  options: { showTime?: boolean } = {},
): void {
  if (!container) return;
  container.replaceChildren();

  const level = snapshot?.personal.levels[selected];
  const strip = node('div', '', 'telemetry-strip');

  if (snapshot) {
    const bestScore = level?.bestScore;
    const scoreStat = node('div', '', 'telemetry-item');
    scoreStat.append(node('span', '本关最高', 'telemetry-label'));
    const scoreVal = node('strong', bestScore == null ? '未通关' : formatNumber(bestScore), 'telemetry-val mono');
    if (level?.scoreRank) scoreVal.append(node('em', rankText(level.scoreRank), 'rank-chip mono'));
    scoreStat.append(scoreVal);
    strip.append(scoreStat);
  } else {
    const cachedTime = offlineRecord?.best[selected];
    const localStat = node('div', '', 'telemetry-item');
    localStat.append(node('span', cachedTime === undefined ? '本机纪录' : '本机最快', 'telemetry-label'));
    const localVal = node(
      'strong',
      cachedTime === undefined ? '未通关' : formatTimeMs(cachedTime * 1000),
      'telemetry-val mono',
    );
    localStat.append(localVal);
    strip.append(localStat);
  }

  if (options.showTime !== false && snapshot) {
    const time = level?.bestTimeMs ?? null;
    const timeStat = node('div', '', 'telemetry-item');
    timeStat.append(node('span', '最快用时', 'telemetry-label'));
    const timeVal = node('strong', time === null ? '—' : formatTimeMs(time), 'telemetry-val mono');
    if (level?.timeRank) timeVal.append(node('em', rankText(level.timeRank), 'rank-chip mono'));
    timeStat.append(timeVal);
    strip.append(timeStat);
  }

  const totalStat = node('div', '', 'telemetry-item');
  totalStat.append(node('span', '总分', 'telemetry-label'));
  const totalVal = node(
    'strong',
    snapshot ? formatNumber(snapshot.personal.totalScore) : '离线',
    'telemetry-val mono',
  );
  if (snapshot?.personal.totalScoreRank) {
    totalVal.append(node('em', rankText(snapshot.personal.totalScoreRank), 'rank-chip mono'));
  }
  totalStat.append(totalVal);
  strip.append(totalStat);

  container.append(strip);
}

/** Rich 4-metric personal profile bar for the dedicated Leaderboard view. */
export function renderLeaderboardPersonalCard(
  container: HTMLElement | null,
  snapshot: CompetitionSnapshot | null,
  selected: DifficultyId,
): void {
  if (!container) return;
  container.replaceChildren();

  if (!snapshot) {
    container.append(
      node('p', '离线记录保存在本机；登录 Google 后同步全难度最高分、用时与全球排名。', 'personal-note'),
    );
    return;
  }

  const level = snapshot.personal.levels[selected];
  const grid = node('div', '', 'arena-personal-grid');

  const card = (label: string, value: string, rank?: number | null) => {
    const item = node('div', '', 'arena-stat');
    item.append(node('span', label, 'arena-stat-label'));
    const valueRow = node('div', '', 'arena-stat-value mono');
    valueRow.append(node('strong', value));
    if (rank != null) valueRow.append(node('em', `第 ${rank} 名`, 'rank-chip mono'));
    item.append(valueRow);
    return item;
  };

  grid.append(
    card('勋章权重', `${snapshot.personal.weight} 分`, snapshot.personal.medalRank),
    card('综合总分', formatNumber(snapshot.personal.totalScore), snapshot.personal.totalScoreRank),
    card(
      `${DIFFICULTIES[selected].label} · 最高分`,
      level.bestScore == null ? '未通关' : formatNumber(level.bestScore),
      level.scoreRank,
    ),
    card(
      `${DIFFICULTIES[selected].label} · 最快用时`,
      level.bestTimeMs == null ? '未通关' : formatTimeMs(level.bestTimeMs),
      level.timeRank,
    ),
  );

  container.append(grid);
}

/** Present the score engine's bill, never recompute it in UI code. */
export function renderSettlement(container: HTMLElement | null, result: RunResult): void {
  if (!container) return;
  container.replaceChildren();
  const bill = node('div', '', 'settlement-bill');
  const breakdown = result.breakdown;
  bill.append(
    pair('基础分', formatNumber(breakdown.base)),
    pair('时间奖励', `+${formatNumber(breakdown.timeBonus)}`, 'is-bonus'),
    pair('拾取奖励', `+${formatNumber(breakdown.pickupBonus)}`, 'is-bonus'),
    pair('回声扣分', `−${formatNumber(breakdown.echoPenalty)}`, 'is-penalty'),
    pair('最终结算（最低 0）', formatNumber(result.score), 'is-total'),
  );
  container.append(bill, node('p', '仅成功发出的回声扣分；仅玩家首次拾取计奖励。', 'personal-note'));
}
