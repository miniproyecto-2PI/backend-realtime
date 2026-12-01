export const signalEvents = ['webrtc:offer', 'webrtc:answer', 'webrtc:ice-candidate'] as const;
type SignalEvent = typeof signalEvents[number];

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function parseRoomId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/.test(value.trim())
    ? value.trim() : undefined;
}

export function parseRoomPayload(value: unknown): string | undefined {
  return parseRoomId(record(value)?.roomId);
}

function nullableString(value: unknown, max: number): value is string | null | undefined {
  return value == null || (typeof value === 'string' && value.length <= max);
}

export function parseSignal(event: SignalEvent, value: unknown) {
  const body = record(value);
  const roomId = parseRoomId(body?.roomId);
  const to = body?.to;
  if (!body || !roomId || typeof to !== 'string' || !/^[\w-]{1,128}$/.test(to)) return;
  if (event === 'webrtc:ice-candidate') {
    const ice = record(body.candidate);
    if (!ice || typeof ice.candidate !== 'string' || ice.candidate.length > 4096 ||
      !nullableString(ice.sdpMid, 256) || !nullableString(ice.usernameFragment, 256)) return;
    const index = ice.sdpMLineIndex;
    if (index != null && (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 65535)) return;
    if (ice.candidate && ice.sdpMid == null && index == null) return;
    const { candidate, sdpMid, sdpMLineIndex, usernameFragment } = ice;
    return { roomId, to, payload: { candidate: { candidate, sdpMid, sdpMLineIndex, usernameFragment } } };
  }
  const description = record(body.description);
  const type = event === 'webrtc:offer' ? 'offer' : 'answer';
  if (description?.type !== type || typeof description.sdp !== 'string' ||
      !description.sdp.length || description.sdp.length > 65536) return;
  return { roomId, to, payload: { description: { type, sdp: description.sdp } } };
}
