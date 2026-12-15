import type { Session } from '@supabase/supabase-js';

export const SESSION_IDLE_MS = 60 * 60 * 1000;
export const SESSION_MAX_MS = 12 * 60 * 60 * 1000;
export const SESSION_WARNING_MS = 2 * 60 * 1000;

export type SessionExpiryReason = 'idle' | 'absolute';
export type SessionEndReason = SessionExpiryReason | 'manual';
export type SessionActivity = {
  sessionId: string;
  startedAt: number;
  lastActivityAt: number;
  expiredReason?: SessionEndReason;
};

export function sessionIdentity(session: Session | null) {
  if (!session) return null;
  try {
    const payload = session.access_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(payload));
    if (typeof claims.session_id === 'string' && claims.session_id) return claims.session_id;
  } catch {
    // Older sessions can still be identified without inspecting a refresh token.
  }
  return `${session.user.id}:${session.user.last_sign_in_at ?? 'legacy'}`;
}

export function readSessionActivity(value: string | null, sessionId: string): SessionActivity | null {
  if (!value) return null;
  try {
    const record = JSON.parse(value) as SessionActivity;
    if (record.sessionId !== sessionId || !Number.isFinite(record.startedAt) ||
      !Number.isFinite(record.lastActivityAt) || record.startedAt <= 0 ||
      record.lastActivityAt < record.startedAt ||
      (record.expiredReason !== undefined && !['idle', 'absolute', 'manual'].includes(record.expiredReason))) return null;
    return record;
  } catch {
    return null;
  }
}

export function evaluateSession(activity: SessionActivity, now: number) {
  const absoluteDeadline = activity.startedAt + SESSION_MAX_MS;
  const idleDeadline = activity.lastActivityAt + SESSION_IDLE_MS;
  const reason = activity.expiredReason ??
    (absoluteDeadline <= idleDeadline ? 'absolute' : 'idle');
  const remainingMs = Math.min(absoluteDeadline, idleDeadline) - now;
  return {
    reason,
    expired: Boolean(activity.expiredReason) || remainingMs <= 0,
    warning: remainingMs <= SESSION_WARNING_MS,
    remainingSeconds: Math.max(0, Math.ceil(remainingMs / 1000)),
  };
}
