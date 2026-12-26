import { DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyId } from '../game/config';
import { cloudConfigured } from '../game/cloud';
import { Leaderboard, type CompetitionSnapshot } from '../game/leaderboard';
import { loadGameSettings } from '../game/settings';
import { authStore } from '../spa/auth-store';
import { formatNumber, formatTimeMs, renderLeaderboardPersonalCard } from '../ui/competition-view';
import { createMedalArt } from '../ui/medal-art';
import { showUiNotice, syncSegmentedIndicator } from '../ui/effects';
import { uiAudio } from '../ui/ui-audio';
import type { MountedView } from './legal-views';

type RankingTab = 'medals' | 'time' | 'score' | 'total';

const LEADERBOARD_HTML = `
<div class="page-shell competition-shell" id="leaderboard-content">
  <header class="page-topbar">
    <a class="btn-ghost nav-back" href="/" data-sfx="back">
      <svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" /></svg>
      <span>返回迷宫</span>
    </a>
    <span class="topbar-crumb mono">ECHO MAZE · ARENA</span>
    <div class="topbar-actions">
      <div class="account-pill">
        <span class="status-dot" id="lb-auth-dot" aria-hidden="true"></span>
        <span id="leaderboard-account" class="mono">未登录</span>
        <button id="leaderboard-login" class="btn-pill btn-pill-accent" type="button">Google 登录</button>
        <button id="leaderboard-logout" class="btn-pill" type="button" hidden>退出</button>
      </div>
    </div>
  </header>

  <section class="arena-hero">
    <div class="arena-hero-copy">
      <p class="eyebrow mono">GLOBAL TELEMETRY · 实时竞技</p>
      <h1>回声竞技榜</h1>
      <p class="arena-subtitle">记录每一次黑暗突围。勋章与总分跨难度统计，用时与单关分数按难度独立排名。</p>
    </div>
    <button id="leaderboard-refresh" class="btn-secondary refresh-btn" type="button">
      <svg class="ui-icon refresh-icon" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M16.5 10a6.5 6.5 0 1 1-1.7-4.4M16.5 3.5v3.2h-3.2" />
      </svg>
      <span>刷新榜单</span>
    </button>
  </section>

  <section class="arena-personal glass-card" aria-labelledby="personal-title">
    <div class="arena-personal-head">
      <h2 id="personal-title">我的竞技档案</h2>
      <span id="leaderboard-page-status" class="status-pill mono" role="status" aria-live="polite">正在读取竞技榜…</span>
    </div>
    <div id="leaderboard-personal"></div>
  </section>

  <div class="arena-controls">
    <div class="segmented-tabs" id="leaderboard-tabs" role="tablist" aria-label="排行榜类型">
      <button id="tab-medals" role="tab" aria-selected="true" aria-controls="leaderboard-panel" data-ranking="medals" data-sfx="tab">勋章榜</button>
      <button id="tab-time" role="tab" aria-selected="false" aria-controls="leaderboard-panel" tabindex="-1" data-ranking="time" data-sfx="tab">用时榜</button>
      <button id="tab-score" role="tab" aria-selected="false" aria-controls="leaderboard-panel" tabindex="-1" data-ranking="score" data-sfx="tab">单关分数榜</button>
      <button id="tab-total" role="tab" aria-selected="false" aria-controls="leaderboard-panel" tabindex="-1" data-ranking="total" data-sfx="tab">总分榜</button>
    </div>

    <div class="difficulty-pills" id="leaderboard-difficulty-field" role="group" aria-label="按难度筛选" hidden>
      <button type="button" class="diff-pill is-active" data-lb-diff="tutorial" data-sfx="select" data-sfx-step="0">新手</button>
      <button type="button" class="diff-pill" data-lb-diff="easy" data-sfx="select" data-sfx-step="1">简单</button>
      <button type="button" class="diff-pill" data-lb-diff="normal" data-sfx="select" data-sfx-step="2">普通</button>
      <button type="button" class="diff-pill" data-lb-diff="hard" data-sfx="select" data-sfx-step="3">困难</button>
    </div>
  </div>

  <p id="ranking-rule" class="ranking-rule"></p>

  <section id="leaderboard-panel" class="arena-panel glass-card" role="tabpanel" aria-labelledby="tab-medals" tabindex="0">
    <div id="leaderboard-table"></div>
  </section>

  <footer id="competition-footer" class="page-footer">
    <span>只统计有效通关成绩。同档重复通关取最好成绩，不重复累加。</span>
    <nav class="legal-links" aria-label="隐私与条款">
      <a href="/privacy">隐私政策</a>
      <span aria-hidden="true">·</span>
      <a href="/terms">服务条款</a>
    </nav>
  </footer>
</div>
`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function mountLeaderboardView(container: HTMLElement): MountedView {
  document.title = '回声迷宫 · 竞技榜';
  container.innerHTML = LEADERBOARD_HTML;

  const service = new Leaderboard();
  const statusEl = container.querySelector<HTMLElement>('#leaderboard-page-status')!;
  const host = container.querySelector<HTMLElement>('#leaderboard-table')!;
  const ruleEl = container.querySelector<HTMLElement>('#ranking-rule')!;
  const panel = container.querySelector<HTMLElement>('#leaderboard-panel')!;
  const diffBar = container.querySelector<HTMLElement>('#leaderboard-difficulty-field')!;
  const tabsHost = container.querySelector<HTMLElement>('#leaderboard-tabs')!;
  const refreshBtn = container.querySelector<HTMLButtonElement>('#leaderboard-refresh')!;
  const accountEl = container.querySelector<HTMLElement>('#leaderboard-account')!;
  const authDot = container.querySelector<HTMLElement>('#lb-auth-dot')!;
  const loginBtn = container.querySelector<HTMLButtonElement>('#leaderboard-login')!;
  const logoutBtn = container.querySelector<HTMLButtonElement>('#leaderboard-logout')!;
  const personalHost = container.querySelector<HTMLElement>('#leaderboard-personal')!;

  const tabButtons = [...container.querySelectorAll<HTMLButtonElement>('[data-ranking]')];
  const diffButtons = [...container.querySelectorAll<HTMLButtonElement>('[data-lb-diff]')];

  let tab: RankingTab = 'medals';
  let selectedDiff: DifficultyId = 'tutorial';
  let snapshot: CompetitionSnapshot | null = null;
  let refreshId = 0;
  let disposed = false;

  const syncIndicators = () => {
    const activeTab = tabButtons.find((b) => b.dataset.ranking === tab) ?? null;
    syncSegmentedIndicator(tabsHost, activeTab);
  };

  const onResize = () => syncIndicators();
  window.addEventListener('resize', onResize, { passive: true });

  function paint(): void {
    if (disposed) return;
    diffBar.hidden = tab !== 'time' && tab !== 'score';

    tabButtons.forEach((button) => {
      const selected = button.dataset.ranking === tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    diffButtons.forEach((button) => {
      const active = button.dataset.lbDiff === selectedDiff;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    panel.setAttribute('aria-labelledby', `tab-${tab}`);
    requestAnimationFrame(syncIndicators);

    const titles: Record<RankingTab, string> = {
      medals: '勋章榜',
      time: `${DIFFICULTIES[selectedDiff].label} · 用时榜`,
      score: `${DIFFICULTIES[selectedDiff].label} · 单关分数榜`,
      total: '总分榜',
    };
    ruleEl.textContent =
      tab === 'medals'
        ? '按已获勋章权重从高到低排序。同档不重复累加，同权重共享名次。'
        : tab === 'time'
          ? '按所选难度最快单局用时从低到高排序。同毫秒共享名次。'
          : tab === 'score'
            ? '按所选难度最高单局分数从高到低排序。同分共享名次。'
            : '总分 = 新手最高分 + 简单最高分 + 普通最高分 + 困难最高分。未通关记 0，同档重复通关只取最高分；同分共享名次。';

    renderLeaderboardPersonalCard(personalHost, snapshot, selectedDiff);
    host.replaceChildren();

    if (!snapshot) {
      const empty = el('div', '', 'arena-empty');
      const state = authStore.snapshot;
      if (!state.user && state.ready) {
        const msg = el(
          'p',
          cloudConfigured() && state.health?.ok
            ? '使用 Google 登录后即可同步个人成绩并浏览全球玩家竞技榜。'
            : cloudConfigured()
              ? '当前未连接云端后端（本地预览请运行 pnpm run dev:cf），登录后可同步个人成绩与全球竞技榜。'
              : '当前为离线模式，仅支持本地离线探索。',
        );
        empty.append(msg);
        if (authStore.canShowLogin()) {
          const cta = el('button', '使用 Google 登录', 'btn-primary arena-empty-cta');
          cta.type = 'button';
          cta.title = authStore.loginHint();
          cta.addEventListener('click', () => {
            try {
              authStore.signIn();
            } catch (error) {
              const message = (error as Error).message;
              statusEl.textContent = message;
              showUiNotice(message, 'warn');
              uiAudio.play('error');
            }
          });
          empty.append(cta);
        }
      } else {
        empty.append(el('p', '正在同步云端榜单数据…'));
      }
      host.append(empty);
      return;
    }

    const rows =
      tab === 'medals'
        ? snapshot.medalRanks
        : tab === 'total'
          ? snapshot.totalScoreRanks
          : tab === 'time'
            ? snapshot.timeRanks[selectedDiff]
            : snapshot.scoreRanks[selectedDiff];

    statusEl.textContent = `${titles[tab]} · ${rows.length} 位玩家`;

    if (!rows.length) {
      const empty = el('div', '', 'arena-empty');
      empty.append(el('p', '该榜单尚无通关记录，成为第一位留名迷宫的探索者吧。'));
      const go = el('a', '立即挑战迷宫', 'btn-primary arena-empty-cta');
      go.href = '/';
      empty.append(go);
      host.append(empty);
      return;
    }

    const wrap = el('div', '', 'table-scroll');
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', `${titles[tab]}表格，可横向滚动`);

    const table = el('table', '', 'competition-table');
    table.append(el('caption', titles[tab], 'sr-only'));

    const head = el('thead');
    const tr = el('tr');
    const headers =
      tab === 'medals'
        ? ['名次', '玩家', '勋章权重', '已获勋章']
        : tab === 'total'
          ? ['名次', '玩家', '总分', ...DIFFICULTY_ORDER.map((l) => `${DIFFICULTIES[l].label}`)]
          : tab === 'time'
            ? ['名次', '玩家', '最快用时', '单关分数', '回声', '拾取']
            : ['名次', '玩家', '最高分', '用时', '回声', '拾取'];

    headers.forEach((text, index) => {
      const th = el('th', text);
      th.scope = 'col';
      if (index !== 1 && !(tab === 'medals' && index === 3)) th.className = 'num';
      tr.append(th);
    });
    head.append(tr);
    table.append(head);

    const body = el('tbody');
    rows.forEach((row, rowIndex) => {
      const line = el('tr', '', 'board-animate-row');
      line.style.setProperty('--row-i', String(Math.min(rowIndex, 18)));
      const isMe = row.userId === snapshot!.playerId;
      if (isMe) line.classList.add('is-me');
      if (row.rank <= 3) line.classList.add(`is-top-${row.rank}`);

      const rankCell = el('td', '', 'num rank-cell');
      const rankPill = el('span', `#${row.rank}`, `rank-badge rank-badge--${row.rank <= 3 ? row.rank : 'other'} mono`);
      rankCell.append(rankPill);
      line.append(rankCell);

      const playerCell = el('td', '', 'player-cell');
      playerCell.append(el('span', row.name, 'player-name'));
      if (isMe) playerCell.append(el('span', '我', 'self-tag'));
      line.append(playerCell);

      const metrics =
        'weight' in row
          ? [String(row.weight)]
          : 'totalScore' in row
            ? [
                formatNumber(row.totalScore),
                ...DIFFICULTY_ORDER.map((l) => formatNumber(row.scores[l] ?? 0)),
              ]
            : tab === 'time'
              ? [formatTimeMs(row.timeMs), formatNumber(row.score), String(row.echoes), String(row.pickups)]
              : [formatNumber(row.score), formatTimeMs(row.timeMs), String(row.echoes), String(row.pickups)];

      metrics.forEach((value, idx) => {
        const td = el('td', value, idx === 0 ? 'num mono metric-primary' : 'num mono');
        line.append(td);
      });

      if ('medals' in row) {
        const td = el('td');
        const medals = el('div', '', 'ranking-medals');
        for (const level of row.medals) {
          const badge = el('span', '', `ranking-medal tier-${level}`);
          badge.title = `${DIFFICULTIES[level].label} · ${DIFFICULTIES[level].medal}`;
          badge.append(createMedalArt(level), el('span', DIFFICULTIES[level].label));
          medals.append(badge);
        }
        td.append(medals);
        line.append(td);
      }

      body.append(line);
    });

    table.append(body);
    wrap.append(table);
    host.append(wrap);
  }

  async function refresh(): Promise<void> {
    const token = ++refreshId;
    refreshBtn.disabled = true;
    refreshBtn.classList.add('is-loading');
    statusEl.textContent = '正在读取竞技榜…';
    panel.setAttribute('aria-busy', 'true');
    try {
      const auth = await authStore.init();
      if (disposed || token !== refreshId) return;
      if (!auth.user) {
        snapshot = null;
        paint();
        statusEl.textContent =
          cloudConfigured() && auth.health?.ok ? '登录后查看云端竞技榜' : '云端竞技榜未连接';
        return;
      }
      await loadGameSettings(true);
      const ok = await service.init();
      if (disposed || token !== refreshId) return;
      if (!ok) {
        snapshot = null;
        paint();
        statusEl.textContent = '登录状态已失效，请重新登录';
        return;
      }
      const data = await service.competition();
      if (disposed || token !== refreshId) return;
      snapshot = data;
      paint();
      if (!data) statusEl.textContent = '竞技榜暂不可用，请稍后重试';
    } catch {
      if (!disposed && token === refreshId) {
        snapshot = null;
        paint();
        statusEl.textContent = '竞技榜读取失败，请稍后重试';
        uiAudio.play('error');
      }
    } finally {
      if (!disposed && token === refreshId) {
        refreshBtn.disabled = false;
        refreshBtn.classList.remove('is-loading');
        panel.setAttribute('aria-busy', 'false');
      }
    }
  }

  tabButtons.forEach((button, index) => {
    button.addEventListener('click', () => {
      tab = button.dataset.ranking as RankingTab;
      paint();
    });
    button.addEventListener('keydown', (event) => {
      const next =
        event.key === 'ArrowRight' || event.key === 'ArrowDown'
          ? (index + 1) % tabButtons.length
          : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
            ? (index + tabButtons.length - 1) % tabButtons.length
            : event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? tabButtons.length - 1
                : -1;
      if (next < 0) return;
      event.preventDefault();
      tabButtons[next].click();
      tabButtons[next].focus();
    });
  });

  diffButtons.forEach((button) => {
    button.addEventListener('click', () => {
      selectedDiff = button.dataset.lbDiff as DifficultyId;
      paint();
    });
  });

  refreshBtn.addEventListener('click', () => {
    void refresh();
  });

  loginBtn.addEventListener('click', () => {
    try {
      authStore.signIn();
    } catch (error) {
      const message = (error as Error).message;
      statusEl.textContent = message;
      showUiNotice(message, 'warn');
      uiAudio.play('error');
    }
  });

  logoutBtn.addEventListener('click', () => {
    void authStore.signOut().then(() => {
      snapshot = null;
      void refresh();
    });
  });

  const unsubAuth = authStore.subscribe((state) => {
    if (disposed) return;
    accountEl.textContent = authStore.statusText(true);
    authDot.classList.toggle('is-online', Boolean(state.user));
    loginBtn.hidden = !authStore.canShowLogin();
    loginBtn.title = authStore.loginHint();
    logoutBtn.hidden = !state.user;
  });

  paint();
  void refresh();

  return {
    dispose() {
      disposed = true;
      refreshId += 1;
      unsubAuth();
      window.removeEventListener('resize', onResize);
      container.replaceChildren();
    },
  };
}
