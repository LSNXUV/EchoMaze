import { validateResourceUrl } from './media-contract';

/** Small URL-keyed decode cache; aborted/failed requests are evicted, not latched. */
export class AudioResources {
  private readonly cache = new Map<string, Promise<AudioBuffer>>();
  private readonly controllers = new Map<AbortController, string>();
  private disposed = false;
  constructor(private ctx: AudioContext, private onError: (message: string) => void = () => {}) {}
  async load(url: string, maxDuration: number): Promise<AudioBuffer> {
    if (this.disposed) throw new Error('Audio resources disposed');
    const key = validateResourceUrl(url), cached = this.cache.get(key);
    if (cached) return this.validate(await cached, maxDuration);
    if (this.cache.size >= 12) this.cache.delete(this.cache.keys().next().value!);
    const controller = new AbortController(); this.controllers.set(controller, key);
    const timer = setTimeout(() => controller.abort(), 15000);
    const request = (async () => {
      const response = await fetch(key, { signal: controller.signal, credentials: 'same-origin', referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (Number(response.headers.get('content-length')) > 20000000) throw new Error('音频超过20MB');
      const data = await response.arrayBuffer();
      if (data.byteLength > 20000000) throw new Error('音频超过20MB');
      const buffer = await this.ctx.decodeAudioData(data);
      if (this.disposed) throw new Error('Audio resources disposed');
      return this.validate(buffer, maxDuration);
    })();
    this.cache.set(key, request);
    try { return await request; }
    catch (error) {
      if (this.cache.get(key) === request) this.cache.delete(key);
      if (!this.disposed) this.onError(`${key}: ${(error as Error).message}`);
      throw error;
    } finally { clearTimeout(timer); this.controllers.delete(controller); }
  }
  private validate(buffer: AudioBuffer, maxDuration: number): AudioBuffer {
    if (!Number.isFinite(buffer.duration) || buffer.duration <= 0 || buffer.duration > maxDuration) {
      throw new Error(`音频时长必须大于0且不超过${maxDuration}秒`);
    }
    return buffer;
  }
  async withFallback(url: string, fallback: string, maxDuration: number): Promise<{ buffer: AudioBuffer | null; url: string; fallback: boolean }> {
    try { return { buffer: await this.load(url, maxDuration), url, fallback: false }; }
    catch {
      if (url !== fallback && !this.disposed) {
        try { return { buffer: await this.load(fallback, maxDuration), url: fallback, fallback: true }; }
        catch { /* fully offline engine can still synthesize a short fallback */ }
      }
      return { buffer: null, url: fallback, fallback: true };
    }
  }
  cancelPending(): void {
    this.controllers.forEach((key, controller) => { this.cache.delete(key); controller.abort(); });
  }
  diagnostics(): { entries: number; requests: number } { return { entries: this.cache.size, requests: this.controllers.size }; }
  dispose(): void {
    this.disposed = true; this.cancelPending();
    this.controllers.clear(); this.cache.clear();
  }
}
