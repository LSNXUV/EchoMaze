import { DIFFICULTIES, DIFFICULTY_ORDER, type DifficultyId } from '../game/config';
import { MUSIC_LAYERS, MUSIC_LABELS, freshMediaDefaults, validateMedia, validateResourceUrl, type AudioResource, type MediaSettings } from '../game/media-contract';
import { AudioResources } from '../game/audio-resources';
import type { GameSettings } from '../game/settings-contract';
import type { AdminService } from '../admin-service';

interface EditorHost {
  service: AdminService;
  busy(): boolean;
  setBusy(value: boolean): void;
  saved(settings: GameSettings): void;
  status(text: string, error?: boolean): void;
  confirm(title: string, description: string): Promise<boolean>;
  onDirtyChange?: () => void;
}
const element = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
const byId = (id: string) => document.getElementById(id)!;

/** Independent draft and version: editing artwork never dirties scoring fields. */
export class AdminMediaEditor {
  private baseline: GameSettings | null = null;
  private draft: MediaSettings = freshMediaDefaults();
  private ctx: AudioContext | null = null;
  private resources: AudioResources | null = null;
  private source: AudioBufferSourceNode | null = null;
  private previewGain: GainNode | null = null;
  private previewToken = 0;
  private currentPreviewKey: string | null = null;

  constructor(private host: EditorHost) {
    byId('media-form').addEventListener('submit', event => { event.preventDefault(); void this.save(); });
    byId('media-stop-preview').addEventListener('click', () => this.stopPreview());
    byId('media-reset').addEventListener('click', () => { void this.resetDefaults(); });
    window.addEventListener('pagehide', () => this.dispose());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.stopPreview(); });
  }

  acceptSnapshot(settings: GameSettings, force = false): void {
    const dirty = this.isDirty();
    if (force || !this.baseline || !dirty) {
      this.stopPreview(); this.baseline = structuredClone(settings); this.draft = structuredClone(settings.media);
      this.paintFields();
    } else if (settings.mediaRevision === this.baseline.mediaRevision) {
      this.baseline = structuredClone(settings); this.paintDirty();
    } else {
      this.error('素材已在其他窗口更新。未保存修改仍保留；请重新读取配置后再修改。');
    }
  }
  isDirty(): boolean {
    return !!this.baseline && JSON.stringify(this.baseline.media) !== JSON.stringify(this.draft);
  }
  getDraft(): MediaSettings {
    return structuredClone(this.draft);
  }
  importDraft(media: MediaSettings): void {
    const validated = validateMedia(media);
    this.stopPreview();
    this.draft = validated;
    this.error('');
    this.paintFields();
  }
  paintDirty(): void {
    byId('media-version').textContent = `素材 M${this.baseline?.mediaRevision ?? '—'}`;
    byId('media-dirty').textContent = this.isDirty() ? '有未保存的素材修改' : '未修改素材';
    byId('save-media').toggleAttribute('disabled', this.host.busy() || !this.isDirty());
    byId('media-stop-preview').toggleAttribute('disabled', this.host.busy() || this.currentPreviewKey === null);
    this.host.onDirtyChange?.();
  }
  private error(text: string): void {
    const node = byId('media-error'); node.textContent = text; node.hidden = !text;
  }
  private changed(key: string): void {
    if (this.currentPreviewKey === key) this.stopPreview();
    this.error(''); this.paintDirty();
  }
  private paintFields(): void {
    byId('media-music-fields').replaceChildren(); byId('media-sfx-fields').replaceChildren(); byId('media-medal-fields').replaceChildren();
    for (const layer of MUSIC_LAYERS) this.audioField(byId('media-music-fields'), `music-${layer}`, MUSIC_LABELS[layer],
      this.draft.music[layer], freshMediaDefaults().music[layer], 300);
    this.audioField(byId('media-sfx-fields'), 'echo', '回声扫描', this.draft.echo, freshMediaDefaults().echo, 30);
    this.audioField(byId('media-sfx-fields'), 'death', '死亡突脸', this.draft.death, freshMediaDefaults().death, 30);
    for (const id of DIFFICULTY_ORDER) this.imageField(id);
    this.paintDirty();
  }
  private urlField(parent: HTMLElement, key: string, label: string, value: string, update: (value: string) => void): HTMLInputElement {
    const wrap = element('label', '', 'admin-field media-url-field'), input = element('input');
    input.type = 'text'; input.id = `media-url-${key}`; input.value = value; input.required = true; input.maxLength = 2048;
    input.inputMode = 'url'; input.autocomplete = 'off'; input.spellcheck = false;
    input.placeholder = 'https://… 或 /audio/…';
    const hint = element('small', 'HTTPS资源链接或本站 / 开头路径'); hint.id = `${input.id}-hint`;
    const error = element('small', '', 'media-field-error'); error.id = `${input.id}-error`; error.hidden = true;
    input.setAttribute('aria-describedby', `${hint.id} ${error.id}`);
    input.addEventListener('input', () => {
      update(input.value); this.changed(key);
      let message = ''; try { validateResourceUrl(input.value, label); } catch (cause) { message = (cause as Error).message; }
      input.setCustomValidity(message); input.setAttribute('aria-invalid', String(!!message));
      error.textContent = message; error.hidden = !message;
    });
    wrap.append(element('span', label), input, hint, error); parent.append(wrap); return input;
  }
  private audioField(parent: HTMLElement, key: string, label: string, resource: AudioResource, fallback: AudioResource, maxDuration: number): void {
    const card = element('div', '', 'media-resource'), row = element('div', '', 'media-resource-controls');
    this.urlField(card, key, `${label}链接`, resource.url, value => { resource.url = value; });
    const volumeLabel = element('label', '', 'admin-field media-volume'), volume = element('input');
    volume.type = 'number'; volume.id = `media-volume-${key}`; volume.min = '0'; volume.max = '100'; volume.step = '1';
    volume.value = String(Math.round(resource.volume * 100)); volume.required = true; volume.inputMode = 'numeric';
    volume.addEventListener('input', () => {
      resource.volume = volume.value === '' ? NaN : Number(volume.value) / 100;
      volume.setAttribute('aria-invalid', String(!volume.checkValidity())); this.changed(key);
    });
    volumeLabel.append(element('span', '音量（%）'), volume);
    const preview = element('button', '试听', 'btn-secondary'); preview.type = 'button'; preview.id = `media-preview-${key}`;
    preview.setAttribute('aria-label', `试听${label}`);
    preview.addEventListener('click', () => { void this.preview(resource, key, label, maxDuration); });
    const restore = element('button', '恢复默认', 'btn-secondary'); restore.type = 'button'; restore.id = `media-default-${key}`;
    restore.setAttribute('aria-label', `恢复${label}默认链接和音量`);
    restore.addEventListener('click', () => { this.stopPreview(); Object.assign(resource, fallback); this.error(''); this.paintFields(); });
    row.append(volumeLabel, preview, restore); card.append(row); parent.append(card);
  }
  private imageField(id: DifficultyId): void {
    const card = element('div', '', 'media-resource media-medal-resource'), preview = element('img');
    const fallback = freshMediaDefaults().medals[id], status = element('small', '', 'media-image-status');
    preview.width = 96; preview.height = 96; preview.decoding = 'async'; preview.referrerPolicy = 'no-referrer';
    preview.alt = `${DIFFICULTIES[id].label}勋章预览`; preview.className = 'media-medal-preview'; preview.dataset.difficulty = id;
    const refresh = () => {
      const configured = this.draft.medals[id].trim(); let usingDefault = false;
      try { validateResourceUrl(configured); } catch { preview.removeAttribute('src'); status.textContent = '填写有效链接后预览'; return; }
      status.textContent = '正在加载图片…';
      preview.onload = () => { status.textContent = usingDefault ? '图片无法加载，预览默认勋章' : '图片已加载'; };
      preview.onerror = () => {
        if (!usingDefault && configured !== fallback) { usingDefault = true; preview.src = fallback; }
        else { preview.onerror = null; status.textContent = '图片无法加载，请检查链接及访问权限'; }
      };
      preview.src = configured;
    };
    const url = this.urlField(card, `medal-${id}`, `${DIFFICULTIES[id].label}勋章图片`, this.draft.medals[id], value => { this.draft.medals[id] = value; });
    url.addEventListener('change', refresh);
    const row = element('div', '', 'media-medal-controls'), restore = element('button', '恢复默认', 'btn-secondary'); restore.type = 'button';
    restore.id = `media-default-medal-${id}`; restore.setAttribute('aria-label', `恢复${DIFFICULTIES[id].label}默认勋章`);
    restore.addEventListener('click', () => { this.draft.medals[id] = fallback; this.error(''); this.paintFields(); });
    row.append(preview, status, restore); card.append(row); byId('media-medal-fields').append(card); refresh();
  }
  private async preview(resource: AudioResource, key: string, label: string, maxDuration: number): Promise<void> {
    if (this.host.busy()) return;
    this.stopPreview();
    const token = ++this.previewToken;
    try {
      const url = validateResourceUrl(resource.url, label), volume = resource.volume;
      if (!Number.isFinite(volume) || volume < 0 || volume > 1) throw new Error('音量必须在0–100%之间');
      if (!this.ctx) { this.ctx = new AudioContext(); this.resources = new AudioResources(this.ctx); }
      this.currentPreviewKey = key; this.paintDirty(); this.error('');
      byId('media-preview-status').textContent = `正在加载${label}…`;
      await this.ctx.resume();
      const buffer = await this.resources!.load(url, maxDuration);
      if (token !== this.previewToken || this.host.busy()) return;
      const source = this.ctx.createBufferSource(), gain = this.ctx.createGain();
      source.buffer = buffer; gain.gain.value = volume;
      source.connect(gain).connect(this.ctx.destination);
      this.source = source; this.previewGain = gain;
      source.addEventListener('ended', () => {
        source.disconnect(); gain.disconnect();
        if (this.source === source) {
          this.source = null; this.previewGain = null; this.currentPreviewKey = null;
          byId('media-preview-status').textContent = '试听已结束'; this.paintDirty();
        }
      }, { once: true });
      source.start(); source.stop(this.ctx.currentTime + Math.min(15, buffer.duration));
      byId('media-preview-status').textContent = `正在试听${label} · ${Math.round(volume * 100)}% · 最多15秒`;
    } catch (error) {
      if (token !== this.previewToken) return;
      this.currentPreviewKey = null; this.paintDirty();
      this.error(`试听失败：${(error as Error).message}。跨域音频需允许CORS，链接需可直接访问。`);
      byId('media-preview-status').textContent = '试听失败，请检查资源链接';
    }
  }
  stopPreview(): void {
    this.previewToken++; this.resources?.cancelPending();
    if (this.source) { try { this.source.stop(); } catch { /* already stopped */ } this.source.disconnect(); }
    this.previewGain?.disconnect(); this.source = null; this.previewGain = null; this.currentPreviewKey = null;
    byId('media-preview-status').textContent = '未试听'; this.paintDirty();
  }
  dispose(): void {
    this.stopPreview(); this.resources?.dispose(); this.resources = null;
    void this.ctx?.close(); this.ctx = null;
  }
  private async resetDefaults(): Promise<void> {
    if (this.host.busy() || !await this.host.confirm('恢复默认素材', '只在表单中恢复音乐、音效与四张勋章。点击「保存素材」后生效，不影响关卡参数或成绩。')) return;
    this.stopPreview(); this.draft = freshMediaDefaults(); this.error(''); this.paintFields();
  }
  private async save(): Promise<void> {
    if (this.host.busy() || !this.baseline || !this.isDirty()) return;
    let media: MediaSettings;
    try {
      media = validateMedia(this.draft);
      const invalid = document.querySelector<HTMLInputElement>('#media-form input:invalid');
      if (invalid) { invalid.focus(); invalid.reportValidity(); return; }
    } catch (error) { this.error((error as Error).message); return; }
    if (!await this.host.confirm('保存音乐与勋章', `将发布素材 M${this.baseline.mediaRevision + 1}，刷新页面或下一局开始生效。不会提升关卡参数版本、删除成绩或重置勋章。`)) return;
    this.stopPreview(); this.host.setBusy(true); this.error('');
    try {
      const updated = await this.host.service.saveMedia(media, this.baseline.mediaRevision);
      this.host.saved(updated); this.acceptSnapshot(updated, true);
      this.host.status(`已保存素材 M${updated.mediaRevision}，刷新或下一局生效。关卡参数与成绩未改动。`);
    } catch (error) {
      this.error(`保存失败：${(error as Error).message}`); this.host.status('素材未保存，请检查错误后重试。', true);
    } finally { this.host.setBusy(false); this.paintDirty(); }
  }
}
