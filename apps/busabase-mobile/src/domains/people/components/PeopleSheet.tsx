import type { PersonRef } from "busabase-core/domains/people/person-ref";
import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { NativeBottomSheet } from "~/components/native-screen";
import { AgentCard, type AgentRef } from "./AgentCard";
import { PersonCard } from "./PersonCard";

export type Identity = { person: PersonRef } | { agent: AgentRef };

const PeopleSheetContext = createContext<((who: Identity) => void) | null>(null);

/** Names of people and agents under it open a card. Without it they are only words. */
export function PeopleSheetProvider({ children }: { children: ReactNode }) {
  // Kept while the sheet slides away, so that it does not empty on its way out.
  const [who, setWho] = useState<Identity | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback((next: Identity) => {
    setWho(next);
    setIsOpen(true);
  }, []);
  const close = useCallback(() => setIsOpen(false), []);
  return (
    <PeopleSheetContext.Provider value={open}>
      {children}
      {who ? (
        <NativeBottomSheet onClose={close} visible={isOpen}>
          {"person" in who ? (
            <PersonCard onClose={close} person={who.person} />
          ) : (
            <AgentCard agent={who.agent} onClose={close} />
          )}
        </NativeBottomSheet>
      ) : null}
    </PeopleSheetContext.Provider>
  );
}

/** Opens the card of a person or an agent. Null where names are only words. */
export const useOpenIdentity = () => useContext(PeopleSheetContext);
