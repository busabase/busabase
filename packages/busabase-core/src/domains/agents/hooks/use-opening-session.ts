"use client";

import type { AgentSessionVO } from "busabase-contract/domains/agents/types";
import { useCallback, useRef, useState } from "react";

/** A new session the user is already in, while the server is still creating it. */
export interface OpeningSession {
  /** Stands in for the session's id, and stays the conversation's key afterwards. */
  key: string;
  startedAt: string;
  session: Promise<AgentSessionVO>;
  /** Set when it could not be created. The user stays here, with what they wrote. */
  error: unknown;
}

/**
 * Opens a new session at once instead of after the server's answer.
 *
 * Waiting for the answer in the old session loses whatever is typed meanwhile:
 * the composer belongs to one conversation and is replaced with it. Here the
 * conversation exists from the click, under a key that outlives the switch from
 * "being created" to the real session, so its composer is never replaced.
 */
export function useOpeningSession(handlers: {
  /** The user is still in it. */
  onOpened: (session: AgentSessionVO) => void;
  /** It failed after the user had gone to another session. */
  onFailedElsewhere: (error: unknown) => void;
}) {
  const [opening, setOpening] = useState<OpeningSession | null>(null);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const current = useRef<OpeningSession | null>(null);
  const count = useRef(0);
  const latestHandlers = useRef(handlers);
  latestHandlers.current = handlers;

  const show = useCallback((next: OpeningSession | null) => {
    current.current = next;
    setOpening(next);
  }, []);

  /** Also the retry: a failed one keeps its key, and so its composer. */
  const open = useCallback(
    (create: () => Promise<AgentSessionVO>): Promise<AgentSessionVO> => {
      const shown = current.current;
      if (shown && !shown.error) return shown.session;
      const next: OpeningSession = {
        key: shown?.key ?? `opening:${++count.current}`,
        startedAt: shown?.startedAt ?? new Date().toISOString(),
        session: create(),
        error: null,
      };
      show(next);
      next.session.then(
        (session) => {
          setKeys((previous) => ({ ...previous, [session.id]: next.key }));
          if (current.current !== next) return;
          show(null);
          latestHandlers.current.onOpened(session);
        },
        (error: unknown) => {
          if (current.current === next) show({ ...next, error: error ?? new Error() });
          else latestHandlers.current.onFailedElsewhere(error);
        },
      );
      return next.session;
    },
    [show],
  );

  /** The user picked another session. The new one still appears in the list. */
  const leave = useCallback(() => show(null), [show]);

  /** One key per conversation, the same before and after it has an id. */
  const keyOf = useCallback((sessionId: string) => keys[sessionId] ?? sessionId, [keys]);

  return { opening, open, leave, keyOf };
}

/** What the page shows until the server's own answer replaces it. */
export const openingSessionVO = (
  { key, startedAt, error }: OpeningSession,
  agent: Pick<AgentSessionVO, "slug" | "agentName" | "transport">,
): AgentSessionVO => ({
  ...agent,
  id: key,
  status: error ? "failed" : "connecting",
  createdAt: startedAt,
  lastActivityAt: startedAt,
  error: null,
  title: null,
  modelOption: null,
});
