"use client";

import { KeyRound } from "lucide-react";
import { createContext, useContext } from "react";

/**
 * How a host opens its Vault settings. Busabase Cloud and the open-source app
 * keep settings in different dialogs, so the shell around the dashboard
 * provides this (`BusabaseDashboardShell`'s `onOpenVaultSettings`). Without
 * one, the link opens the Cloud's settings URL in a new tab, so whatever the
 * person was typing here stays where it is.
 */
const OpenVaultSettingsContext = createContext<(() => void) | null>(null);

export const OpenVaultSettingsProvider = OpenVaultSettingsContext.Provider;

interface Props {
  label: string;
}

/** "Open Vault settings": where a person saves the secrets a step names. */
export function VaultSettingsLink({ label }: Props) {
  const open = useContext(OpenVaultSettingsContext);
  const className =
    "inline-flex w-fit items-center gap-1 text-[11px] text-primary leading-snug hover:underline";
  if (open) {
    return (
      <button className={className} data-vault-settings-link="" onClick={open} type="button">
        <KeyRound aria-hidden="true" className="size-3" />
        {label}
      </button>
    );
  }
  return (
    <a
      className={className}
      data-vault-settings-link=""
      href="?settings=account&tab=vault"
      rel="noreferrer"
      target="_blank"
    >
      <KeyRound aria-hidden="true" className="size-3" />
      {label}
    </a>
  );
}
