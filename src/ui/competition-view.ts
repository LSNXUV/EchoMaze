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
  return value == null ? '未上榜' : `第 ${value} 名`;
}
function node<K extends keyof HTMLElementTagNameMap>(tag: K, text: string, className = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.textContent = text;
  el.className = className;
  return el;
}
function pair(label: string, value: string): HTMLElement {
  const row = node('div', '', 'personal-pair');
  row.append(node('span', label), node('strong', value, 'mono'));
  return row;
}

/** Only the authenticated player's own metrics belong in game overlays. */
export function renderPersonalSummary(
  container: HTMLElement | null, snapshot: CompetitionSnapshot | null,
  selected: DifficultyId, offlineRecord?: MedalRecord, options: { showTime?: boolean } = {},
): void {
  if (!container) return;
  container.replaceChildren();
  const level = snapshot?.personal.levels[selected];
  const section = node('section', '', 'personal-level personal-compact');
  section.append(node('h3', `${DIFFICULTIES[selected].label} · 最好成绩`, 'personal-level-title'));
  const bestScore = level?.bestScore;
  section.append(pair('最好分数', bestScore === null || bestScore === undefined ? '未通关'
    : `${formatNumber(bestScore)}${level?.scoreRank ? ` · ${rankText(level.scoreRank)}` : ''}`));
  if (options.showTime !== false) {
    const cachedTime = offlineRecord?.best[selected];
    const time = level?.bestTimeMs ?? (cachedTime === undefined ? null : cachedTime * 1000);
    section.append(pair(snapshot ? '最快用时' : '本机最快', time === null ? '未通关'
      : `${formatTimeMs(time)}${level?.timeRank ? ` · ${rankText(level.timeRank)}` : ''}`));
  }
  section.append(pair('总分', snapshot ? `${formatNumber(snapshot.personal.totalScore)}${snapshot.personal.totalScoreRank
    ? ` · ${rankText(snapshot.personal.totalScoreRank)}` : ''}` : '待同步'));
  container.append(section);
  if (!snapshot) container.append(node('p', '离线记录仅保存在本机；登录后查看总分与名次。', 'personal-note'));
}

/** Present the score engine's bill, never recompute it in UI code. */
export function renderSettlement(container: HTMLElement | null, result: RunResult): void {
  if (!container) return;
  container.replaceChildren();
  const bill = node('div', '', 'settlement-bill');
  const breakdown = result.breakdown;
  bill.append(pair('基础分', formatNumber(breakdown.base)), pair('时间奖励', `+${formatNumber(breakdown.timeBonus)}`), pair('拾取奖励', `+${formatNumber(breakdown.pickupBonus)}`), pair('回声扣分', `−${formatNumber(breakdown.echoPenalty)}`), pair('最终分数（最低 0）', formatNumber(result.score)));
  container.append(bill, node('p', '仅成功发出的回声扣分；仅玩家首次拾取计奖励。', 'personal-note'));
}
