import './styles.css';
import { installAdminShortcut } from './ui/admin-shortcut';
installAdminShortcut();
import { probeCloudHealth, cloudConfigured } from './game/cloud';
void probeCloudHealth();
import { DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyId } from './game/config';
import { Leaderboard, type CompetitionSnapshot } from './game/leaderboard';
import { loadGameSettings } from './game/settings';
import { authFailed, currentUser, displayName, loginWithGoogle, logout } from './auth';
import { formatTimeMs, formatNumber, renderPersonalSummary } from './ui/competition-view';
import { createMedalArt } from './ui/medal-art';

const service = new Leaderboard();
const status = document.getElementById('leaderboard-page-status')!;
const host = document.getElementById('leaderboard-table')!;
const rule = document.getElementById('ranking-rule')!;
const select = document.getElementById('leaderboard-difficulty') as HTMLSelectElement;
const refreshButton = document.getElementById('leaderboard-refresh') as HTMLButtonElement;
const accountName = document.getElementById('leaderboard-account')!;
const loginButton = document.getElementById('leaderboard-login') as HTMLButtonElement;
const logoutButton = document.getElementById('leaderboard-logout') as HTMLButtonElement;
let tab: 'medals' | 'time' | 'score' | 'total' = 'medals';
let snapshot: CompetitionSnapshot | null = null, refreshId = 0;
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, value = '') => {
  const element = document.createElement(tag); element.textContent = value; return element;
};
function paint(): void {
  const id = select.value as DifficultyId;
  document.getElementById('leaderboard-difficulty-field')!.hidden = tab !== 'time' && tab !== 'score';
  document.querySelectorAll<HTMLElement>('[data-ranking]').forEach((button) => {
    const selected = button.dataset.ranking === tab;
    button.setAttribute('aria-selected', String(selected)); button.tabIndex = selected ? 0 : -1;
  });
  document.getElementById('leaderboard-panel')!.setAttribute('aria-labelledby', `tab-${tab}`);
  const titles = { medals: '勋章榜', time: `${DIFFICULTIES[id].label} · 用时榜`,
    score: `${DIFFICULTIES[id].label} · 单关分数榜`, total: '总分榜' };
  rule.textContent = tab === 'medals' ? '按已获勋章权重从高到低排序。同档不重复累加，同权重共享名次。'
    : tab === 'time' ? '按所选难度最快单局用时从低到高排序。同毫秒共享名次。'
    : tab === 'score' ? '按所选难度最高单局分数从高到低排序。同分共享名次。'
    : '总分 = 新手最高分 + 简单最高分 + 普通最高分 + 困难最高分。未通关记 0，同档重复通关只取最高分；同分共享名次。';
  host.replaceChildren();
  renderPersonalSummary(document.getElementById('leaderboard-personal'), snapshot, id);
  if (!snapshot) return;
  const rows = tab === 'medals' ? snapshot.medalRanks : tab === 'total' ? snapshot.totalScoreRanks
    : tab === 'time' ? snapshot.timeRanks[id] : snapshot.scoreRanks[id];
  status.textContent = `${titles[tab]} · ${rows.length} 位玩家`;
  if (!rows.length) { const empty = node('p', '暂无成绩，通关后即可参与。'); empty.className = 'competition-empty'; host.append(empty); return; }
  const wrap = node('div'); wrap.className = 'table-scroll'; wrap.tabIndex = 0;
  wrap.setAttribute('role', 'region'); wrap.setAttribute('aria-label', `${titles[tab]}表格，可横向滚动`);
  const table = node('table'); table.className = 'competition-table';
  table.append(node('caption', titles[tab]));
  const head = node('thead'), tr = node('tr');
  const headers = tab === 'medals' ? ['名次', '玩家', '勋章权重', '勋章']
    : tab === 'total' ? ['名次', '玩家', '总分', ...DIFFICULTY_ORDER.map(level => `${DIFFICULTIES[level].label}最高分`)]
    : tab === 'time' ? ['名次', '玩家', '最快用时', '单关分数', '回声', '拾取']
    : ['名次', '玩家', '最高分', '用时', '回声', '拾取'];
  headers.forEach((text, index) => {
    const th = node('th', text); th.scope = 'col';
    if (index !== 1 && !(tab === 'medals' && index === 3)) th.className = 'num'; tr.append(th);
  });
  head.append(tr); table.append(head);
  const body = node('tbody');
  for (const row of rows) {
    const line = node('tr'); if (row.userId === snapshot.playerId) line.classList.add('is-me');
    const name = row.userId === snapshot.playerId ? `${row.name}（我）` : row.name;
    const values = 'weight' in row ? [row.rank, name, row.weight]
      : 'totalScore' in row ? [row.rank, name, formatNumber(row.totalScore), ...DIFFICULTY_ORDER.map(level => formatNumber(row.scores[level] ?? 0))]
      : tab === 'time' ? [row.rank, name, formatTimeMs(row.timeMs), formatNumber(row.score), row.echoes, row.pickups]
      : [row.rank, name, formatNumber(row.score), formatTimeMs(row.timeMs), row.echoes, row.pickups];
    values.forEach((value, index) => {
      const td = node('td', String(value)); td.className = index === 1 ? 'player-cell' : 'num'; line.append(td);
    });
    if ('medals' in row) {
      const td = node('td'), medals = node('div'); medals.className = 'ranking-medals';
      for (const level of row.medals) {
        const badge = node('span'); badge.className = 'ranking-medal';
        badge.append(createMedalArt(level), node('span', DIFFICULTIES[level].label)); medals.append(badge);
      }
      td.append(medals); line.append(td);
    }
    body.append(line);
  }
  table.append(body); wrap.append(table); host.append(wrap);
}
async function refresh(): Promise<void> {
  const token = ++refreshId; refreshButton.disabled = true; status.textContent = '正在读取竞技榜…';
  document.getElementById('leaderboard-panel')!.setAttribute('aria-busy', 'true');
  try {
    const user = await currentUser();
    if (token !== refreshId) return;
    if (!user) {
      const health = await probeCloudHealth();
      if (token !== refreshId) return;
      snapshot = null; paint();
      status.textContent = cloudConfigured() && health.ok ? '登录后查看云端竞技榜。' : '云端竞技榜尚未配置或未连接。';
      return;
    }
    await loadGameSettings(true);
    const ok = await service.init();
    if (token !== refreshId) return;
    if (!ok) { snapshot = null; paint(); status.textContent = '竞技榜登录状态失效，请重新登录。'; return; }
    const data = await service.competition();
    if (token !== refreshId) return;
    snapshot = data; paint(); if (!data) status.textContent = '竞技榜暂不可用，请稍后重试。';
  } catch { if (token === refreshId) { snapshot = null; paint(); status.textContent = '竞技榜读取失败，请稍后重试。'; } }
  finally { if (token === refreshId) { refreshButton.disabled = false; document.getElementById('leaderboard-panel')!.setAttribute('aria-busy', 'false'); } }
}
const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-ranking]')];
buttons.forEach((button, index) => {
  button.addEventListener('click', () => { tab = button.dataset.ranking as typeof tab; paint(); });
  button.addEventListener('keydown', (event) => {
    const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? (index + 1) % buttons.length
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? (index + buttons.length - 1) % buttons.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : -1;
    if (next < 0) return; event.preventDefault(); buttons[next].click(); buttons[next].focus();
  });
});
select.addEventListener('change', paint); refreshButton.addEventListener('click', () => { void refresh(); });
loginButton.addEventListener('click', () => {
  try { loginWithGoogle(); } catch (error) { status.textContent = (error as Error).message; }
});
logoutButton.addEventListener('click', () => { void logout().then(() => location.reload()); });
async function initAccount(): Promise<void> {
  if (authFailed()) accountName.textContent = 'Google 登录失败';
  const user = await currentUser();
  if (!user) return;
  console.info(`[Cloudflare D1] signed in · ${user.id} · ${user.email}`);
  accountName.textContent = displayName(user);
  loginButton.hidden = true; logoutButton.hidden = false;
}
paint();
void initAccount();
void refresh();
