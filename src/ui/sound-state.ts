/**
 * Global mute state shared across Three.js game audio and SPA UI sound effects.
 * M key and any audio toggle button update this single source of truth.
 */

type MuteListener = (muted: boolean) => void;

const STORAGE_KEY = 'echomaze.audio.muted';

function readInitialMute(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

let mutedState = readInitialMute();
const listeners = new Set<MuteListener>();

export function isAudioMuted(): boolean {
  return mutedState;
}

export function setAudioMuted(next: boolean): void {
  if (mutedState === next) return;
  mutedState = next;
  try {
    localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
  } catch {
    // Storage may be blocked in restricted contexts.
  }
  for (const listener of listeners) listener(mutedState);
}

export function toggleAudioMuted(): boolean {
  setAudioMuted(!mutedState);
  return mutedState;
}

export function onAudioMuteChange(listener: MuteListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
