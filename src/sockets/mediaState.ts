export interface MediaState {
  micEnabled: boolean;
  cameraEnabled: boolean;
  screenEnabled?: boolean;
}

/** US-14: conexión que comparte pantalla en una sala (puede haber varias a la vez). */
export interface Presenter {
  peerId: string;
  uid: string;
  name: string;
  startedAt: string;
}

export const MEDIA_OFF: MediaState = { micEnabled: false, cameraEnabled: false };

export function parseMediaState(value: unknown): MediaState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { micEnabled, cameraEnabled, screenEnabled } = value as Record<string, unknown>;
  if (typeof micEnabled !== 'boolean' || typeof cameraEnabled !== 'boolean' ||
      (screenEnabled !== undefined && typeof screenEnabled !== 'boolean')) return;
  return { micEnabled, cameraEnabled, ...(screenEnabled ? { screenEnabled: true } : {}) };
}

export function combineMedia(first: MediaState, second: MediaState): MediaState {
  return {
    micEnabled: first.micEnabled || second.micEnabled,
    cameraEnabled: first.cameraEnabled || second.cameraEnabled,
    ...(first.screenEnabled || second.screenEnabled ? { screenEnabled: true } : {}),
  };
}

export function sameMedia(first: MediaState, second: MediaState): boolean {
  return first.micEnabled === second.micEnabled && first.cameraEnabled === second.cameraEnabled &&
    Boolean(first.screenEnabled) === Boolean(second.screenEnabled);
}
