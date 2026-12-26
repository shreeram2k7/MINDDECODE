export type TimerWarningLevel = 'normal' | 'warning_5m' | 'critical_1m' | 'expired';

/**
 * Computes clock skew between server UTC time and client Date.now().
 * Positive offset means server clock is ahead of client clock.
 */
export function computeServerClockOffsetMs(serverNowIso: string, clientNowMs = Date.now()): number {
  const serverMs = new Date(serverNowIso).getTime();
  if (Number.isNaN(serverMs)) return 0;
  return serverMs - clientNowMs;
}

/**
 * Computes remaining countdown seconds strictly from the server deadline + clock offset.
 */
export function computeRemainingSeconds(
  serverDeadlineIso: string | null,
  clockOffsetMs = 0,
  clientNowMs = Date.now()
): number {
  if (!serverDeadlineIso) return 0;
  const deadlineMs = new Date(serverDeadlineIso).getTime();
  if (Number.isNaN(deadlineMs)) return 0;
  const adjustedNow = clientNowMs + clockOffsetMs;
  return Math.max(0, Math.floor((deadlineMs - adjustedNow) / 1000));
}

export function getTimerWarningLevel(remainingSeconds: number): TimerWarningLevel {
  if (remainingSeconds <= 0) return 'expired';
  if (remainingSeconds <= 60) return 'critical_1m';
  if (remainingSeconds <= 300) return 'warning_5m';
  return 'normal';
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatCompletionDuration(totalSeconds: number | null | undefined): string {
  if (totalSeconds === null || totalSeconds === undefined || totalSeconds <= 0) return '—';
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}
