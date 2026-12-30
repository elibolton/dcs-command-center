export const SILENCE_MS = 10_000;

export function feedLabel(connected: boolean, replay: boolean, age: number | null, online?: boolean, paused?: boolean) {
  if (replay) return 'Replay';
  if (!connected) return 'Reconnecting';
  if (age === null) return 'Waiting';
  if (!online || age >= SILENCE_MS) return 'Stale';
  return paused ? 'Paused' : 'Live';
}

// Use server-side age at receipt to avoid depending on matching system clocks.
export function sampleTime(received: number, sent: number, lastSeen: number) {
  return received - Math.max(0, sent - lastSeen);
}

export function checkConnection(now: number, lastFrame: number, lastCheck: number, resumed: boolean) {
  if (now - lastFrame >= SILENCE_MS || now < lastFrame) return 'reconnect';
  if (resumed || now - lastCheck >= SILENCE_MS) return 'snapshot';
  return 'ok';
}
