import { AdminService, type RecordFilter } from '../admin-service';
import { displayName } from '../auth';
import { cloudConfigured, isAdministrator } from '../game/cloud';
import { DIFFICULTIES, type DifficultyId } from '../game/config';
import {
  CHALLENGE_VERSION,
  DEFAULT_SETTINGS,
  DIFFICULTY_FIELDS,
  ITEM_TYPES,
  SCORE_FIELDS,
  validateSettings,
  type GameSettings,
} from '../game/settings-contract';
import {
  MAX_CONFIG_IMPORT_BYTES,
  makeExportFilename,
  parseSettingsImport,
  serializeSettingsExport,
  summarizeConfigImportDiff,
  type ConfigExportScope,
} from '../game/settings-io';
import { validateMedia } from '../game/media-contract';
import type { RunRecordRow } from '../game/competition';
import { authStore } from '../spa/auth-store';
import { router } from '../spa/router';
import { AdminMediaEditor } from '../ui/admin-media';
import { formatNumber, formatTimeMs } from '../ui/competition-view';
import { showUiNotice, syncSegmentedIndicator } from '../ui/effects';
import { uiAudio } from '../ui/ui-audio';
import type { MountedView } from './legal-views';

const ADMIN_HTML = `
<div class="page-shell admin-shell" id="admin-content">
  <header class="page-topbar">
    <a class="btn-ghost nav-back" href="/" data-sfx="back">
      <svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4.5 7 10l5.5 5.5" /></svg>
      <span>返回迷宫</span>
    </a>
    <span class="topbar-crumb mono">ECHO MAZE · ADMIN CONSOLE</span>
    <div class="topbar-actions">
      <a class="btn-ghost" href="/leaderboard">查看竞技榜</a>
      <button id="admin-logout" class="btn-pill" type="button" hidden>退出登录</button>
    </div>
  </header>

  <header class="admin-heading">
    <div>
      <p class="eyebrow mono">LEVELS · MEDIA · RECORDS</p>
      <h1>迷宫管理台</h1>
      <p class="arena-subtitle">关卡参数与音画素材独立保存，通关成绩仅支持查看与删除。</p>
    </div>
    <div class="admin-identity">
      <span id="admin-account" class="mono">正在验证登录身份…</span>
      <span id="admin-version" class="version-badge mono" hidden>—</span>
    </div>
  </header>

  <p id="admin-status" class="admin-status glass-card" role="status" aria-live="polite">正在验证管理员权限…</p>

  <section id="admin-denied" class="admin-card glass-card admin-denied-card" hidden>
    <h2>无管理权限</h2>
    <p id="denied-message">只有管理员账号可以进入管理台。普通玩家无法保存参数或删除成绩。</p>
    <div class="admin-actions">
      <button id="admin-login" class="btn-primary" type="button">使用 Google 登录</button>
      <a class="btn-secondary" href="/">返回游戏</a>
      <button id="retry-auth" class="btn-ghost" type="button">重新验证</button>
    </div>
  </section>

  <div id="admin-workspace" hidden>
    <div class="admin-workspace-head">
      <div class="segmented-tabs admin-tabs-bar" id="admin-tabs" role="tablist" aria-label="管理内容">
        <button id="tab-config" role="tab" aria-selected="true" aria-controls="config-panel" data-admin-tab="config" data-sfx="tab">
          <span>关卡参数</span><span id="tab-config-dirty" class="tab-dirty-dot" hidden aria-hidden="true"></span>
        </button>
        <button id="tab-media" role="tab" aria-selected="false" aria-controls="media-panel" tabindex="-1" data-admin-tab="media" data-sfx="tab">
          <span>音乐与勋章</span><span id="tab-media-dirty" class="tab-dirty-dot" hidden aria-hidden="true"></span>
        </button>
        <button id="tab-records" role="tab" aria-selected="false" aria-controls="records-panel" tabindex="-1" data-admin-tab="records" data-sfx="tab">通关成绩</button>
      </div>
      <div class="admin-io-bar" aria-label="全部配置导出与导入">
        <button id="export-all-config" class="btn-secondary btn-io" type="button" title="将全部 4 档关卡参数、计分勋章与音乐素材打包导出为 JSON">
          <svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v9.5m0 0-3.5-3.5M10 12.5l3.5-3.5M4 14.5v1.5a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-1.5" /></svg>
          <span>导出全部配置</span>
        </button>
        <button id="import-all-config" class="btn-secondary btn-io" type="button" title="从 JSON 文件导入关卡参数与/或音乐素材到表单草稿">
          <svg class="ui-icon" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 13.5V4m0 0L6.5 7.5M10 4l3.5 3.5M4 14.5v1.5a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-1.5" /></svg>
          <span>导入配置</span>
        </button>
        <input id="import-config-file" type="file" accept="application/json,.json" hidden />
      </div>
    </div>

    <section id="config-panel" role="tabpanel" aria-labelledby="tab-config">
      <div class="admin-toolbar glass-card">
        <label class="admin-select-label">
          <span>选择关卡</span>
          <select id="admin-difficulty">
            <option value="tutorial">新手</option>
            <option value="easy">简单</option>
            <option value="normal">普通</option>
            <option value="hard">困难</option>
          </select>
        </label>
        <p id="config-summary" class="mono"></p>
        <div class="admin-toolbar-actions">
          <button id="export-gameplay-config" class="btn-ghost btn-io-inline" type="button" title="仅导出全部 4 档关卡参数、勋章权重与计分规则">导出关卡参数</button>
          <button id="import-gameplay-config" class="btn-ghost btn-io-inline" type="button" title="仅导入关卡参数到草稿（不改动音乐与勋章素材）">导入关卡参数</button>
          <button id="reload-settings" class="btn-secondary" type="button">重新读取配置</button>
        </div>
      </div>

      <form id="config-form" novalidate>
        <div class="admin-config-grid">
          <section class="admin-card glass-card">
            <h2>地图、怪物与冲刺</h2>
            <p class="admin-caption">地图尺寸、怪物追逐行为与 Shift 冲刺蓄力共同决定关卡压力。</p>
            <div id="world-fields" class="admin-fields"></div>
          </section>
          <section class="admin-card glass-card">
            <h2>道具生成</h2>
            <p class="admin-caption">类型权重按总和归一化；概率不等于最终道具数量。</p>
            <div id="item-fields" class="admin-fields"></div>
            <p id="item-weight-summary" class="admin-caption mono"></p>
          </section>
          <section class="admin-card glass-card">
            <h2>回声感知</h2>
            <p class="admin-caption">每次回声仍会暴露玩家位置。</p>
            <div id="echo-fields" class="admin-fields"></div>
          </section>
          <section class="admin-card glass-card">
            <h2>勋章与计分</h2>
            <p class="admin-caption">基础分 + 时间奖励 + 拾取奖励 − 回声扣分。</p>
            <div id="score-fields" class="admin-fields"></div>
          </section>
        </div>

        <p id="config-error" class="admin-error" role="alert" hidden></p>

        <div class="admin-savebar glass-card">
          <p id="config-dirty" role="status">未修改配置</p>
          <div class="admin-actions">
            <button id="reset-difficulty" type="button" class="btn-secondary">恢复本关默认值</button>
            <button id="save-settings" type="submit" class="btn-primary" disabled>保存参数</button>
          </div>
        </div>
        <p class="admin-caption">保存后从新一局开始使用新参数，进行中的对局不会被强行改动。保存会提升参数版本，旧参数成绩不参与当前排名，但不会自动删除。需删除时请前往「通关成绩」。</p>
      </form>
    </section>

    <section id="media-panel" role="tabpanel" aria-labelledby="tab-media" hidden>
      <div class="admin-toolbar glass-card">
        <h2>音乐与勋章</h2>
        <p id="media-version" class="mono">素材 —</p>
        <div class="admin-toolbar-actions">
          <button id="export-media-config" class="btn-ghost btn-io-inline" type="button" title="仅导出背景音乐、音效与四档勋章链接配置">导出素材配置</button>
          <button id="import-media-config" class="btn-ghost btn-io-inline" type="button" title="仅导入音乐与勋章素材到草稿（不改动关卡参数）">导入素材配置</button>
          <button id="reload-media" class="btn-secondary" type="button">重新读取配置</button>
        </div>
      </div>
      <p class="admin-caption">直接填写HTTPS资源链接或本站素材路径。音频需可直接访问，跨域音频源需允许CORS；音效最长30秒、背景音乐最长300秒、单文件不超过20MB。加载失败时回退默认素材。</p>
      <form id="media-form" novalidate>
        <div class="admin-config-grid media-config-grid">
          <section class="admin-card glass-card media-music-card">
            <h2>背景音乐</h2>
            <p class="admin-caption">保留环境、追逐与低音三层。音量是原混音的比例，0%关闭该层。</p>
            <div id="media-music-fields" class="media-fields"></div>
          </section>
          <section class="admin-card glass-card">
            <h2>游戏音效</h2>
            <p class="admin-caption">回声使用上传的scanner.mp3；突脸保留现有音色作为默认。0%关闭对应音效。</p>
            <div id="media-sfx-fields" class="media-fields"></div>
            <div class="media-preview-bar">
              <p id="media-preview-status" role="status">未试听</p>
              <button id="media-stop-preview" type="button" class="btn-secondary" disabled>停止试听</button>
            </div>
          </section>
          <section class="admin-card glass-card media-medals-card">
            <h2>四档勋章图片</h2>
            <p class="admin-caption">默认1.png–4.png依次对应新手、简单、普通、困难。首页、通关结算与竞技榜共用这组图片。</p>
            <div id="media-medal-fields" class="media-medal-fields"></div>
          </section>
        </div>
        <p id="media-error" class="admin-error" role="alert" hidden></p>
        <div class="admin-savebar glass-card">
          <p id="media-dirty" role="status">未修改素材</p>
          <div class="admin-actions">
            <button id="media-reset" type="button" class="btn-secondary">恢复全部默认素材</button>
            <button id="save-media" type="submit" class="btn-primary" disabled>保存素材</button>
          </div>
        </div>
        <p class="admin-caption">素材独立保存，不改变关卡参数、分数、成绩批次或已获得勋章。刷新页面或下一局生效；进行中的对局不强行切换。</p>
      </form>
    </section>

    <section id="records-panel" role="tabpanel" aria-labelledby="tab-records" hidden>
      <div class="admin-toolbar glass-card">
        <label>
          <span>关卡</span>
          <select id="records-difficulty">
            <option value="all">全部关卡</option>
            <option value="tutorial">新手</option>
            <option value="easy">简单</option>
            <option value="normal">普通</option>
            <option value="hard">困难</option>
          </select>
        </label>
        <label>
          <span>参数版本</span>
          <select id="records-version">
            <option value="all">全部版本</option>
            <option value="current">当前参数</option>
            <option value="outdated">已失效参数</option>
          </select>
        </label>
        <button id="records-refresh" class="btn-secondary" type="button">刷新成绩</button>
      </div>
      <section class="admin-card glass-card">
        <div class="admin-section-heading">
          <div>
            <h2>全员通关记录</h2>
            <p id="records-count" role="status">正在读取…</p>
          </div>
          <div class="admin-actions">
            <button id="delete-selected" class="btn-danger" type="button" disabled>删除选中</button>
            <button id="clear-records" class="btn-danger" type="button">清空全部成绩</button>
          </div>
        </div>
        <p class="admin-caption">只可查看与删除。删除会影响对应玩家的排名及勋章，不支持修改成绩、补造分数或恢复。</p>
        <div id="records-table" aria-live="polite"></div>
        <div class="admin-pagination">
          <button id="records-prev" class="btn-secondary" type="button" disabled>上一页</button>
          <span id="records-page" class="mono">第 1 页</span>
          <button id="records-next" class="btn-secondary" type="button" disabled>下一页</button>
        </div>
      </section>
    </section>
  </div>

  <footer class="page-footer">
    <span>管理员由服务端配置或 D1 管理员标记授权，管理操作由服务端接口校验，隐藏入口不是权限保护。</span>
    <nav class="legal-links" aria-label="隐私与条款">
      <a href="/privacy">隐私政策</a>
      <span aria-hidden="true">·</span>
      <a href="/terms">服务条款</a>
    </nav>
  </footer>
</div>

<dialog id="confirm-dialog" class="admin-dialog" aria-labelledby="confirm-title">
  <form method="dialog">
    <h2 id="confirm-title">确认操作</h2>
    <p id="confirm-description"></p>
    <label id="confirm-phrase-label" hidden>
      <span>输入「清空全部成绩」确认</span>
      <input id="confirm-phrase" autocomplete="off" />
    </label>
    <p id="confirm-error" class="admin-error" role="alert" hidden></p>
    <div class="admin-actions">
      <button value="cancel" class="btn-secondary" autofocus>取消</button>
      <button id="confirm-accept" value="confirm" class="btn-danger">确认</button>
    </div>
  </form>
</dialog>
`;

const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') => {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = cls;
  return element;
};

export function mountAdminView(container: HTMLElement): MountedView {
  document.title = '回声迷宫 · 管理后台';
  container.innerHTML = ADMIN_HTML;

  const $ = <T extends HTMLElement = HTMLElement>(id: string): T =>
    container.querySelector<T>(`#${id}`)!;

  const service = new AdminService();
  let saved: GameSettings | null = null;
  let draft: GameSettings | null = null;
  let busy = false;
  let pageIndex = 0;
  let total = 0;
  let refreshToken = 0;
  let rows: RunRecordRow[] = [];
  let cursors: Array<string | undefined> = [undefined];
  let disposed = false;
  const selected = new Set<string>();

  const status = (text: string, error = false) => {
    if (disposed) return;
    $('admin-status').textContent = text;
    $('admin-status').classList.toggle('is-error', error);
    if (error) uiAudio.play('error');
  };

  async function confirmAction(title: string, description: string, phrase = false): Promise<boolean> {
    const dialog = $('confirm-dialog') as HTMLDialogElement;
    const accept = $('confirm-accept') as HTMLButtonElement;
    $('confirm-title').textContent = title;
    $('confirm-description').textContent = description;
    $('confirm-phrase-label').hidden = !phrase;
    const input = $('confirm-phrase') as HTMLInputElement;
    input.value = '';
    accept.disabled = phrase;
    const update = () => {
      accept.disabled = phrase && input.value !== '清空全部成绩';
    };
    input.addEventListener('input', update);
    dialog.showModal();
    return new Promise((resolve) =>
      dialog.addEventListener(
        'close',
        () => {
          input.removeEventListener('input', update);
          resolve(dialog.returnValue === 'confirm');
        },
        { once: true },
      ),
    );
  }

  function isDirty(): boolean {
    return Boolean(
      saved &&
        draft &&
        JSON.stringify({ ...saved, media: undefined, mediaRevision: undefined }) !==
          JSON.stringify({ ...draft, media: undefined, mediaRevision: undefined }),
    );
  }

  function paintVersion(): void {
    if (!saved) return;
    $('admin-version').hidden = false;
    $('admin-version').textContent = `参数 R${saved.revision} / 成绩批次 ${saved.scoreEpoch}`;
  }

  function paintTabDirtyDots(): void {
    const cfgDot = container.querySelector<HTMLElement>('#tab-config-dirty');
    const mediaDot = container.querySelector<HTMLElement>('#tab-media-dirty');
    if (cfgDot) cfgDot.hidden = !isDirty();
    if (mediaDot) mediaDot.hidden = !mediaEditor?.isDirty();
  }

  function paintDirty(): void {
    $('config-dirty').textContent = isDirty() ? '有未保存的修改' : '未修改配置';
    $('save-settings').toggleAttribute('disabled', busy || !isDirty());
    paintTabDirtyDots();
  }

  function paintSelection(): void {
    const button = $('delete-selected') as HTMLButtonElement;
    button.disabled = busy || selected.size === 0;
    button.textContent = selected.size ? `删除选中（${selected.size}）` : '删除选中';
  }

  function setBusy(value: boolean): void {
    busy = value;
    container
      .querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(
        '#admin-workspace input, #admin-workspace button, #admin-workspace select',
      )
      .forEach((control) => {
        control.disabled = value;
      });
    $('admin-workspace').setAttribute('aria-busy', String(value));
    if (!value) {
      paintDirty();
      mediaEditor.paintDirty();
      paintSelection();
      $('records-prev').toggleAttribute('disabled', pageIndex === 0);
      $('records-next').toggleAttribute('disabled', !cursors[pageIndex + 1]);
    }
  }

  const mediaEditor = new AdminMediaEditor({
    service,
    busy: () => busy,
    setBusy,
    confirm: confirmAction,
    status,
    onDirtyChange: () => paintTabDirtyDots(),
    saved: (settings) => {
      if (saved) {
        saved.media = structuredClone(settings.media);
        saved.mediaRevision = settings.mediaRevision;
      }
      if (draft) {
        draft.media = structuredClone(settings.media);
        draft.mediaRevision = settings.mediaRevision;
      }
      paintVersion();
      paintDirty();
    },
  });

  function numericField(
    parent: HTMLElement,
    key: string,
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    hint: string,
    update: (value: number) => void,
  ): void {
    const wrap = node('label', '', 'admin-field');
    const name = node('span', label);
    const input = node('input');
    input.type = 'number';
    input.id = `field-${key}`;
    input.value = String(value);
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.required = true;
    input.inputMode = step === 1 ? 'numeric' : 'decimal';
    input.addEventListener('input', () => {
      update(input.value === '' ? Number.NaN : Number(input.value));
      input.setAttribute('aria-invalid', String(!input.checkValidity()));
      $('config-error').hidden = true;
      paintDirty();
      paintSummaries();
    });
    wrap.append(name, input);
    if (hint) {
      const description = node('small', hint);
      description.id = `${input.id}-hint`;
      input.setAttribute('aria-describedby', description.id);
      wrap.append(description);
    }
    parent.append(wrap);
  }

  function paintSummaries(): void {
    if (!draft) return;
    const id = $('admin-difficulty') as HTMLSelectElement;
    const cfg = draft.difficulties[id.value as DifficultyId];
    $('config-summary').textContent = `${cfg.cols} × ${cfg.rows} / ${cfg.hunters} 只怪物 / 冲刺 ${cfg.sprintDuration}s / 候选道具 ${cfg.items}`;
    const sum = ITEM_TYPES.reduce((value, kind) => value + (cfg.itemWeights[kind] || 0), 0);
    const labels = ['冰冻', '加速', '穿墙'];
    $('item-weight-summary').textContent = sum
      ? ITEM_TYPES.map((kind, i) => `${labels[i]} ${Math.round((cfg.itemWeights[kind] / sum) * 100)}%`).join(' / ')
      : '至少一个类型权重必须大于 0';
  }

  function paintFields(): void {
    if (!draft) return;
    const id = ($('admin-difficulty') as HTMLSelectElement).value as DifficultyId;
    const config = draft.difficulties[id];
    for (const name of ['world-fields', 'item-fields', 'echo-fields', 'score-fields']) {
      $(name).replaceChildren();
    }
    for (const field of DIFFICULTY_FIELDS) {
      const group =
        field.key.startsWith('item') || field.key === 'items'
          ? 'item-fields'
          : field.key.startsWith('pulse') || field.key === 'revealDuration'
            ? 'echo-fields'
            : 'world-fields';
      numericField(
        $(group),
        String(field.key),
        field.label,
        config[field.key] as number,
        field.min,
        field.max,
        field.step,
        field.hint ?? '',
        (value) => {
          (config as unknown as Record<string, number>)[field.key] = value;
        },
      );
    }
    ITEM_TYPES.forEach((kind, i) =>
      numericField(
        $('item-fields'),
        `weight-${kind}`,
        `${['冰冻', '加速', '穿墙'][i]}权重`,
        config.itemWeights[kind],
        0,
        1000,
        1,
        '',
        (value) => {
          config.itemWeights[kind] = value;
        },
      ),
    );
    numericField(
      $('score-fields'),
      'medal-weight',
      '通关勋章权重',
      draft.medalWeights[id],
      1,
      1000,
      1,
      '同关重复通关不会叠加',
      (value) => {
        draft!.medalWeights[id] = value;
      },
    );
    for (const field of SCORE_FIELDS) {
      numericField(
        $('score-fields'),
        field.key,
        field.label,
        draft.scoreRules[id][field.key],
        field.min,
        field.max,
        1,
        '',
        (value) => {
          draft!.scoreRules[id][field.key] = value;
        },
      );
    }
    paintVersion();
    paintSummaries();
    paintDirty();
  }

  function safeDate(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.valueOf()) ? '—' : date.toLocaleString('zh-CN', { hour12: false });
  }

  function paintRecords(): void {
    if (!saved) return;
    const host = $('records-table');
    host.replaceChildren();
    $('records-count').textContent = `共 ${total} 条记录 · 本页 ${rows.length} 条 · 选中 ${selected.size} 条`;
    $('records-page').textContent = `第 ${pageIndex + 1} 页 / 每页 25 条`;
    $('records-prev').toggleAttribute('disabled', pageIndex === 0 || busy);
    $('records-next').toggleAttribute('disabled', !cursors[pageIndex + 1] || busy);
    if (!rows.length) {
      host.append(node('p', '暂无符合条件的通关记录。', 'admin-empty'));
      paintSelection();
      return;
    }
    const scroll = node('div', '', 'table-scroll');
    scroll.tabIndex = 0;
    scroll.setAttribute('aria-label', '全员通关记录，可横向滚动查看全部字段');
    const table = node('table', '', 'competition-table admin-records-table');
    table.append(node('caption', '全员通关记录，成绩不可编辑', 'sr-only'));
    const head = node('thead');
    const header = node('tr');
    for (const title of ['选择', '玩家', '难度', '用时', '分数', '回声', '拾取', '参数', '完成时间', '操作']) {
      const th = node('th', title);
      th.scope = 'col';
      header.append(th);
    }
    const selectAll = node('input');
    selectAll.type = 'checkbox';
    selectAll.setAttribute('aria-label', '选择本页全部记录');
    selectAll.checked = rows.every((row) => selected.has(row.$id));
    selectAll.indeterminate = selected.size > 0 && !selectAll.checked;
    selectAll.addEventListener('change', () => {
      rows.forEach((row) => {
        if (selectAll.checked) selected.add(row.$id);
        else selected.delete(row.$id);
      });
      paintRecords();
    });
    header.children[0].replaceChildren(selectAll);
    head.append(header);
    table.append(head);

    const body = node('tbody');
    for (const row of rows) {
      const line = node('tr');
      const td = node('td');
      const checkbox = node('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected.has(row.$id);
      checkbox.setAttribute('aria-label', `选择 ${row.user_name} 的 ${safeDate(row.created_at)} 成绩`);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.add(row.$id);
        else selected.delete(row.$id);
        paintSelection();
        selectAll.checked = rows.every((r) => selected.has(r.$id));
        selectAll.indeterminate = selected.size > 0 && !selectAll.checked;
        $('records-count').textContent = `共 ${total} 条记录 · 本页 ${rows.length} 条 · 选中 ${selected.size} 条`;
      });
      td.append(checkbox);
      line.append(td);
      const current =
        row.rules_version === CHALLENGE_VERSION &&
        row.config_revision === saved.revision &&
        row.score_epoch === saved.scoreEpoch;
      const fields = [
        row.user_name || '匿名玩家',
        DIFFICULTIES[row.difficulty as DifficultyId]?.label ?? '未知难度',
        formatTimeMs(row.time_ms),
        formatNumber(row.score),
        String(row.echo_count),
        `${row.pickup_count}/${row.spawned_items}`,
        `R${row.config_revision} / ${row.score_epoch}${current ? '' : ' · 失效'}`,
        safeDate(row.created_at),
      ];
      fields.forEach((text, i) => {
        const cell = node('td', text, i >= 2 && i <= 6 ? 'mono' : '');
        if (i === 0) cell.title = `用户 ${row.user_id} · 成绩 ${row.$id} · 地图种子 ${row.seed}`;
        line.append(cell);
      });
      const actions = node('td');
      const remove = node('button', '删除', 'btn-danger');
      remove.type = 'button';
      remove.disabled = busy;
      remove.setAttribute('aria-label', `删除 ${row.user_name} 的该条通关成绩`);
      remove.addEventListener('click', () => {
        void deleteSelection([row.$id]);
      });
      actions.append(remove);
      line.append(actions);
      body.append(line);
    }
    table.append(body);
    scroll.append(table);
    host.append(scroll);
    paintSelection();
  }

  function filter(): RecordFilter {
    return {
      difficulty: ($('records-difficulty') as HTMLSelectElement).value,
      version: ($('records-version') as HTMLSelectElement).value as RecordFilter['version'],
    };
  }

  async function loadRecords(reset = false): Promise<void> {
    if (!saved) return;
    if (reset) {
      pageIndex = 0;
      cursors = [undefined];
    }
    const token = ++refreshToken;
    selected.clear();
    $('records-table').setAttribute('aria-busy', 'true');
    $('records-count').textContent = '正在读取通关记录…';
    try {
      const page = await service.listRecords(filter(), saved, cursors[pageIndex]);
      if (disposed || token !== refreshToken) return;
      rows = page.rows;
      total = page.total;
      cursors[pageIndex + 1] = page.nextCursor ?? undefined;
      if (!rows.length && pageIndex > 0) {
        pageIndex--;
        await loadRecords();
        return;
      }
      paintRecords();
    } catch (error) {
      if (!disposed && token === refreshToken) status(`成绩读取失败：${(error as Error).message}`, true);
    } finally {
      if (!disposed && token === refreshToken) $('records-table').setAttribute('aria-busy', 'false');
    }
  }

  async function deleteSelection(ids: string[]): Promise<void> {
    if (
      busy ||
      !ids.length ||
      !(await confirmAction(
        '删除通关成绩',
        `将永久删除 ${ids.length} 条所选成绩，无法恢复。对应玩家的当前排名与勋章将重新计算。`,
      ))
    ) {
      return;
    }
    setBusy(true);
    try {
      const deleted = await service.deleteRecords(ids);
      status(`已删除 ${deleted} 条通关成绩。`);
      await loadRecords();
    } catch (error) {
      status(`删除未全部完成：${(error as Error).message}`, true);
      await loadRecords(true);
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  async function clearAll(): Promise<void> {
    if (
      !saved ||
      !draft ||
      busy ||
      !(await confirmAction(
        '清空全部通关成绩',
        '将删除所有玩家当前及已失效参数的通关成绩，不受页面筛选影响。清空会开启新成绩批次，未结束的旧对局成绩不会重新回到榜上。不可恢复。',
        true,
      ))
    ) {
      return;
    }
    setBusy(true);
    try {
      const result = await service.clearRecords(saved.revision, saved.scoreEpoch);
      saved = result.settings;
      draft.scoreEpoch = saved.scoreEpoch;
      draft.media = structuredClone(saved.media);
      draft.mediaRevision = saved.mediaRevision;
      mediaEditor.acceptSnapshot(saved);
      status(`已清空 ${result.deleted} 条成绩，开启成绩批次 ${saved.scoreEpoch}。`);
      paintVersion();
      await loadRecords(true);
    } catch (error) {
      status(`清空未全部完成：${(error as Error).message}。请刷新确认剩余成绩后重试。`, true);
      try {
        const latest = await service.readSettings();
        saved.scoreEpoch = latest.scoreEpoch;
        draft.scoreEpoch = latest.scoreEpoch;
        paintVersion();
        await loadRecords(true);
      } catch {
        // Original error remains visible
      }
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  async function save(): Promise<void> {
    if (!saved || !draft || busy || !isDirty()) return;
    try {
      validateSettings(draft);
      const invalid = container.querySelector<HTMLInputElement>('#config-form input:invalid');
      if (invalid) {
        invalid.focus();
        invalid.reportValidity();
        return;
      }
    } catch (error) {
      $('config-error').hidden = false;
      $('config-error').textContent = (error as Error).message;
      uiAudio.play('error');
      return;
    }
    if (
      !(await confirmAction(
        '保存关卡参数',
        `将发布参数 R${saved.revision + 1}。当前所有参数下的成绩将不再参与新排名，但不会自动删除。进行中的对局不改动，下次开局使用新参数。`,
      ))
    ) {
      return;
    }
    setBusy(true);
    try {
      saved = await service.saveSettings(draft, saved.revision);
      draft = structuredClone(saved);
      mediaEditor.acceptSnapshot(saved);
      status(`已保存参数 R${saved.revision}，下一局开始生效。成绩未删除。`);
      paintFields();
      await loadRecords(true);
    } catch (error) {
      status(`保存失败：${(error as Error).message}`, true);
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  async function reloadSettings(): Promise<void> {
    if (
      busy ||
      ((isDirty() || mediaEditor.isDirty()) &&
        !(await confirmAction('放弃未保存修改', '重新读取将放弃本页未保存的关卡与素材修改。')))
    ) {
      return;
    }
    mediaEditor.stopPreview();
    setBusy(true);
    try {
      saved = await service.readSettings();
      draft = structuredClone(saved);
      mediaEditor.acceptSnapshot(saved, true);
      paintFields();
      status(`已读取参数 R${saved.revision} / 素材 M${saved.mediaRevision}。`);
      await loadRecords(true);
    } catch (error) {
      status(`读取失败：${(error as Error).message}`, true);
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  const tabsHost = $('admin-tabs');
  const tabs = [...container.querySelectorAll<HTMLButtonElement>('[data-admin-tab]')];
  let activeTab = 'config';

  const syncTabs = () => {
    const active = tabs.find((t) => t.dataset.adminTab === activeTab) ?? null;
    syncSegmentedIndicator(tabsHost, active);
  };

  function switchTab(name: string): void {
    activeTab = name;
    for (const tab of tabs) {
      const active = tab.dataset.adminTab === name;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    $('config-panel').hidden = name !== 'config';
    $('media-panel').hidden = name !== 'media';
    $('records-panel').hidden = name !== 'records';
    if (name !== 'media') mediaEditor.stopPreview();
    if (name === 'records') void loadRecords(true);
    requestAnimationFrame(syncTabs);
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.adminTab!));
    tab.addEventListener('keydown', (event) => {
      const next =
        event.key === 'ArrowRight'
          ? (i + 1) % tabs.length
          : event.key === 'ArrowLeft'
            ? (i + tabs.length - 1) % tabs.length
            : event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? tabs.length - 1
                : -1;
      if (next < 0) return;
      event.preventDefault();
      tabs[next].click();
      tabs[next].focus();
    });
  });

  let pendingImportScope: ConfigExportScope = 'all';

  function exportConfig(scope: ConfigExportScope): void {
    if (!saved || !draft || busy) return;
    try {
      const candidate: GameSettings = structuredClone(saved);
      if (scope === 'all' || scope === 'gameplay') {
        candidate.difficulties = structuredClone(draft.difficulties);
        candidate.medalWeights = { ...draft.medalWeights };
        candidate.scoreRules = structuredClone(draft.scoreRules);
      }
      if (scope === 'all' || scope === 'media') {
        candidate.media = validateMedia(mediaEditor.getDraft());
      }
      const jsonText = serializeSettingsExport(candidate, scope);
      const filename = makeExportFilename(saved, scope);
      const blob = new Blob([jsonText], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);

      const includesDirty =
        (scope === 'all' && (isDirty() || mediaEditor.isDirty())) ||
        (scope === 'gameplay' && isDirty()) ||
        (scope === 'media' && mediaEditor.isDirty());
      const scopeLabel = scope === 'all' ? '全部配置' : scope === 'gameplay' ? '关卡参数' : '素材配置';
      const suffix = includesDirty ? '（包含当前未保存草稿）' : '';
      status(`已导出${scopeLabel}：${filename}${suffix}`);
      showUiNotice(`已导出${scopeLabel}${suffix}`);
    } catch (error) {
      const message = `导出失败：${(error as Error).message}`;
      status(message, true);
      showUiNotice(message, 'warn');
    }
  }

  function openImportPicker(scope: ConfigExportScope): void {
    if (!saved || !draft || busy) return;
    pendingImportScope = scope;
    const input = $('import-config-file') as HTMLInputElement;
    input.value = '';
    input.click();
  }

  async function importConfigFile(file: File, scope: ConfigExportScope): Promise<void> {
    if (!saved || !draft || busy) return;
    try {
      if (file.size > MAX_CONFIG_IMPORT_BYTES) {
        throw new Error('配置文件体积超过 512 KB 上限，请确认是否选择了正确的配置 JSON');
      }
      const rawText = await file.text();
      const imported = parseSettingsImport(rawText, saved, scope);
      const diff = summarizeConfigImportDiff(draft, mediaEditor.getDraft(), imported);

      const title =
        imported.scope === 'all'
          ? '确认导入全部配置到草稿'
          : imported.scope === 'gameplay'
            ? '确认导入关卡参数到草稿'
            : '确认导入音乐与勋章到草稿';

      const metaParts: string[] = [`文件：${file.name}`];
      if (imported.exportedAt) metaParts.push(`导出时间：${safeDate(imported.exportedAt)}`);
      if (imported.sourceMeta?.revision !== undefined || imported.sourceMeta?.mediaRevision !== undefined) {
        const revText = imported.sourceMeta.revision !== undefined ? `R${imported.sourceMeta.revision}` : '—';
        const mediaText = imported.sourceMeta.mediaRevision !== undefined ? `M${imported.sourceMeta.mediaRevision}` : '—';
        metaParts.push(`来源版本：${revText} / ${mediaText}`);
      }

      const overwriteWarn: string[] = [];
      if (imported.gameplay && isDirty()) overwriteWarn.push('关卡参数');
      if (imported.media && mediaEditor.isDirty()) overwriteWarn.push('音乐与勋章');

      const descLines = [
        metaParts.join(' · '),
        '',
        ...diff.lines,
        '',
        ...(overwriteWarn.length ? [`注意：当前「${overwriteWarn.join('、')}」有未保存修改，导入将覆盖这些草稿。`, ''] : []),
        '导入仅写入当前表单草稿，不会立即发布线上。请核对预览后再点击「保存参数」或「保存素材」生效。',
      ];

      const accepted = await confirmAction(title, descLines.join('\n'));
      if (!accepted || disposed || !draft) return;

      if (imported.gameplay) {
        draft.difficulties = structuredClone(imported.gameplay.difficulties);
        draft.medalWeights = { ...imported.gameplay.medalWeights };
        draft.scoreRules = structuredClone(imported.gameplay.scoreRules);
        $('config-error').hidden = true;
        paintFields();
      }
      if (imported.media) {
        mediaEditor.importDraft(imported.media);
      }
      paintTabDirtyDots();

      if (imported.scope === 'media' && activeTab !== 'media') {
        switchTab('media');
      } else if (imported.scope === 'gameplay' && activeTab !== 'config') {
        switchTab('config');
      } else if (imported.scope === 'all' && activeTab === 'records') {
        switchTab('config');
      }

      const nextActions: string[] = [];
      if (imported.gameplay && isDirty()) nextActions.push('「保存参数」');
      if (imported.media && mediaEditor.isDirty()) nextActions.push('「保存素材」');
      const actionHint = nextActions.length
        ? `请核对后点击${nextActions.join(' / ')}正式生效。`
        : '导入内容与线上当前配置一致，无需保存。';
      const scopeLabel =
        imported.scope === 'all' ? '全部配置' : imported.scope === 'gameplay' ? '关卡参数' : '音乐与勋章素材';
      status(`已导入${scopeLabel}到草稿（${file.name}）。${actionHint}`);
      showUiNotice(`已导入${scopeLabel}到草稿`);
      uiAudio.play('click');
    } catch (error) {
      const message = `导入失败：${(error as Error).message}`;
      status(message, true);
      showUiNotice(message, 'warn');
    }
  }

  $('config-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void save();
  });
  $('admin-difficulty').addEventListener('change', paintFields);
  $('export-all-config').addEventListener('click', () => exportConfig('all'));
  $('import-all-config').addEventListener('click', () => openImportPicker('all'));
  $('export-gameplay-config').addEventListener('click', () => exportConfig('gameplay'));
  $('import-gameplay-config').addEventListener('click', () => openImportPicker('gameplay'));
  $('export-media-config').addEventListener('click', () => exportConfig('media'));
  $('import-media-config').addEventListener('click', () => openImportPicker('media'));
  ($('import-config-file') as HTMLInputElement).addEventListener('change', (event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void importConfigFile(file, pendingImportScope);
  });
  $('reload-settings').addEventListener('click', () => {
    void reloadSettings();
  });
  $('reload-media').addEventListener('click', () => {
    void reloadSettings();
  });
  $('reset-difficulty').addEventListener('click', async () => {
    if (!draft || busy || !(await confirmAction('恢复本关默认值', '只在表单中恢复该关默认参数，点击保存后才会生效。'))) {
      return;
    }
    const id = ($('admin-difficulty') as HTMLSelectElement).value as DifficultyId;
    draft.difficulties[id] = structuredClone(DEFAULT_SETTINGS.difficulties[id]);
    draft.medalWeights[id] = DEFAULT_SETTINGS.medalWeights[id];
    draft.scoreRules[id] = { ...DEFAULT_SETTINGS.scoreRules[id] };
    paintFields();
  });
  $('records-refresh').addEventListener('click', () => {
    void loadRecords(true);
  });
  $('records-difficulty').addEventListener('change', () => {
    void loadRecords(true);
  });
  $('records-version').addEventListener('change', () => {
    void loadRecords(true);
  });
  $('records-prev').addEventListener('click', () => {
    if (!busy && pageIndex > 0) {
      pageIndex--;
      void loadRecords();
    }
  });
  $('records-next').addEventListener('click', () => {
    if (!busy && cursors[pageIndex + 1]) {
      pageIndex++;
      void loadRecords();
    }
  });
  $('delete-selected').addEventListener('click', () => {
    void deleteSelection([...selected]);
  });
  $('clear-records').addEventListener('click', () => {
    void clearAll();
  });

  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (isDirty() || mediaEditor.isDirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  const onResize = () => syncTabs();
  window.addEventListener('resize', onResize, { passive: true });

  const removeRouteGuard = router.addGuard(async (from) => {
    if (from.id !== 'admin') return true;
    if (!isDirty() && !mediaEditor.isDirty()) return true;
    return confirmAction('离开管理后台', '当前有未保存的关卡或素材修改，离开页面将放弃这些修改。');
  });

  async function boot(): Promise<void> {
    status('正在验证管理员权限…');
    $('admin-workspace').hidden = true;
    $('admin-denied').hidden = true;
    $('admin-logout').hidden = true;
    try {
      const auth = await authStore.init(true);
      if (disposed) return;
      if (!auth.user) {
        $('admin-denied').hidden = false;
        $('denied-message').textContent =
          !cloudConfigured() || !auth.health?.ok
            ? '尚未连接云端后端，管理台不可用。'
            : auth.failed
              ? 'Google 登录失败，请重试。'
              : '请使用 Google 登录管理员账号。';
        $('admin-account').textContent = '未登录';
        status('未登录或后端未配置。', true);
        return;
      }
      $('admin-account').textContent = `${displayName(auth.user)} · ${auth.user.email.split('@')[0]}`;
      $('admin-logout').hidden = false;
      if (!isAdministrator(auth.user)) {
        $('admin-denied').hidden = false;
        status('当前账号没有管理员权限。', true);
        return;
      }
      await service.authenticate();
      saved = await service.readSettings();
      if (disposed) return;
      draft = structuredClone(saved);
      $('admin-workspace').hidden = false;
      mediaEditor.acceptSnapshot(saved, true);
      paintFields();
      requestAnimationFrame(syncTabs);
      status(`管理员验证通过 · 参数 R${saved.revision} / 素材 M${saved.mediaRevision}`);
      await loadRecords(true);
    } catch (error) {
      if (disposed) return;
      $('admin-denied').hidden = false;
      $('denied-message').textContent = '读取配置失败，请确认 Cloudflare D1 表结构与绑定已配置。';
      status((error as Error).message, true);
    }
  }

  const adminLoginBtn = $('admin-login') as HTMLButtonElement;
  adminLoginBtn.hidden = !cloudConfigured();
  adminLoginBtn.addEventListener('click', () => {
    try {
      authStore.signIn();
    } catch (error) {
      const message = (error as Error).message;
      status(message, true);
      showUiNotice(message, 'warn');
      uiAudio.play('error');
    }
  });
  $('admin-logout').addEventListener('click', () => {
    void authStore.signOut().then(() => void boot());
  });
  $('retry-auth').addEventListener('click', () => {
    void boot();
  });

  void boot();

  return {
    dispose() {
      disposed = true;
      refreshToken += 1;
      removeRouteGuard();
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('resize', onResize);
      mediaEditor.dispose();
      container.replaceChildren();
    },
  };
}
