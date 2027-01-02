"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { UserRefVO } from "busabase-contract/types";
import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

const NewTaskDialog = lazy(async () => ({
  default: (await import("../../tasks/components/new-task-dialog")).NewTaskDialog,
}));

export interface IdentityCards {
  orpc: BusabaseQueryUtils;
  /** Whoever is looking. They are not offered to ask themselves. */
  viewerId?: string | null;
  /** Opens a new task for this person. */
  ask: (person: UserRefVO) => void;
}

const IdentityCardsContext = createContext<IdentityCards | null>(null);

/**
 * Names of people and agents under it have a card and lead to a page. Without it,
 * or without `orpc`, they are only words: that is how a public page or an embed
 * keeps from telling a visitor anything about the people of a space.
 */
export function IdentityCardsProvider({
  children,
  orpc,
  viewerId,
}: {
  children: ReactNode;
  orpc?: BusabaseQueryUtils;
  viewerId?: string | null;
}) {
  // Here and not in the card: the card is gone as soon as the pointer leaves it.
  const [asked, setAsked] = useState<UserRefVO | null>(null);
  const close = useCallback(() => setAsked(null), []);
  const cards = useMemo(() => (orpc ? { orpc, viewerId, ask: setAsked } : null), [orpc, viewerId]);
  return (
    <IdentityCardsContext.Provider value={cards}>
      {children}
      {orpc && asked ? (
        <Suspense fallback={null}>
          <NewTaskDialog onClose={close} orpc={orpc} person={asked} />
        </Suspense>
      ) : null}
    </IdentityCardsContext.Provider>
  );
}

/** Null where names are only words. */
export const useIdentityCards = (): IdentityCards | null => useContext(IdentityCardsContext);
