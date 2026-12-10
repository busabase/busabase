"use client";

import { createContext, type ReactNode, useContext } from "react";

interface PublicFormSession {
  /** Presentation only. The server independently verifies the session on submit. */
  isSignedIn: boolean;
  /** The host owns authentication and the return URL; core knows neither. */
  onSignIn?: () => void;
}

const PublicFormSessionContext = createContext<PublicFormSession>({ isSignedIn: false });

interface PublicFormSessionProviderProps {
  children: ReactNode;
  value: PublicFormSession;
}

export function PublicFormSessionProvider({ children, value }: PublicFormSessionProviderProps) {
  return (
    <PublicFormSessionContext.Provider value={value}>{children}</PublicFormSessionContext.Provider>
  );
}

export const usePublicFormSession = (): PublicFormSession => useContext(PublicFormSessionContext);
