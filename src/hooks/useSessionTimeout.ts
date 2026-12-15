import { useCallback, useEffect, useRef, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '../lib/supabase';
import { evaluateSession, readSessionActivity, sessionIdentity } from '../lib/sessionPolicy';
import type { SessionActivity, SessionEndReason } from '../lib/sessionPolicy';

type TimeoutState = {
  sessionId: string | null;
  expired: boolean;
  reason: SessionEndReason;
  warning: boolean;
  remainingSeconds: number;
};

export function useSessionTimeout(session: Session | null) {
  const sessionId = sessionIdentity(session);
  const userId = session?.user.id;
  const signedInAt = session?.user.last_sign_in_at;
  const accessToken = session?.access_token;
  const [state, setState] = useState<TimeoutState>({
    sessionId: null, expired: false, reason: 'idle', warning: false, remainingSeconds: 0,
  });
  const handlers = useRef<{ continueSession?: () => void; endSession?: () => void; signOut?: () => void }>({});
  const closingSession = useRef<string | null>(null);

  useEffect(() => {
    if (!sessionId || !userId || !accessToken) return;
    const key = `iconic:session:${userId}:${sessionId}`;
    const now = Date.now();
    const originalSignIn = Date.parse(signedInAt ?? '');
    const load = () => {
      try { return readSessionActivity(localStorage.getItem(key), sessionId); }
      catch { return null; }
    };
    let activity: SessionActivity = load() ?? {
      sessionId,
      startedAt: Number.isFinite(originalSignIn) ? Math.min(originalSignIn, now) : now,
      lastActivityAt: now,
    };
    let dirty = false;
    const persist = () => {
      try {
        const serialized = JSON.stringify(activity);
        if (localStorage.getItem(key) !== serialized) localStorage.setItem(key, serialized);
      }
      catch { /* The current tab still enforces its in-memory deadline. */ }
      dirty = false;
    };
    const merge = () => {
      const other = load();
      if (!other) return;
      activity = {
        sessionId,
        startedAt: Math.min(activity.startedAt, other.startedAt),
        lastActivityAt: Math.max(activity.lastActivityAt, other.lastActivityAt),
        expiredReason: activity.expiredReason ?? other.expiredReason,
      };
    };
    const expire = (reason: SessionEndReason) => {
      activity.expiredReason = reason;
      persist();
      setState(previous => previous.sessionId === sessionId && previous.expired && previous.reason === reason
        ? previous : { sessionId, expired: true, reason, warning: false, remainingSeconds: 0 });
      if (closingSession.current === sessionId) return;
      closingSession.current = sessionId;
      // The local marker blocks this session immediately. Revoking its captured
      // token leaves a subsequent login and its stored credentials untouched.
      void supabase.auth.admin.signOut(accessToken, 'local').catch(() => {});
    };
    const check = () => {
      merge();
      const result = evaluateSession(activity, Date.now());
      if (result.expired) { expire(result.reason); return result; }
      if (dirty) persist();
      setState(previous => {
        const next = { sessionId, ...result };
        return previous.sessionId === sessionId && !previous.expired && previous.warning === result.warning &&
          previous.reason === result.reason && (!result.warning || previous.remainingSeconds === result.remainingSeconds)
          ? previous : next;
      });
      return result;
    };
    const registerActivity = (event: Event) => {
      if (!event.isTrusted) return;
      merge();
      const result = evaluateSession(activity, Date.now());
      // A late click after sleep must not revive an already expired session.
      if (result.expired) { expire(result.reason); return; }
      if (result.warning) return;
      activity.lastActivityAt = Date.now();
      dirty = true;
    };
    const resume = () => { check(); };
    handlers.current = {
      continueSession: () => {
        merge();
        const result = evaluateSession(activity, Date.now());
        if (result.expired) { expire(result.reason); return; }
        if (result.reason === 'absolute' && result.warning) return;
        activity.lastActivityAt = Date.now();
        persist();
        check();
      },
      endSession: () => expire(evaluateSession(activity, Date.now()).reason),
      signOut: () => expire('manual'),
    };
    check();
    if (!activity.expiredReason) persist();
    const timer = window.setInterval(check, 1000);
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input'] as const;
    events.forEach(event => window.addEventListener(event, registerActivity, { passive: true, capture: true }));
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    function onStorage(event: StorageEvent) { if (event.key === key) check(); }
    return () => {
      window.clearInterval(timer);
      if (dirty) persist();
      events.forEach(event => window.removeEventListener(event, registerActivity, true));
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
      handlers.current = {};
    };
  }, [sessionId, userId, signedInAt, accessToken]);

  const continueSession = useCallback(() => handlers.current.continueSession?.(), []);
  const endSession = useCallback(() => handlers.current.endSession?.(), []);
  const signOut = useCallback(() => handlers.current.signOut?.(), []);
  const current = state.sessionId === sessionId;
  return {
    expired: current && state.expired,
    checked: !sessionId || current,
    expirationReason: state.expired && state.reason !== 'manual' ? state.reason : null,
    warning: current && !state.expired && state.warning && state.reason !== 'manual'
      ? { reason: state.reason, remainingSeconds: state.remainingSeconds }
      : null,
    continueSession,
    endSession,
    signOut,
  };
}
