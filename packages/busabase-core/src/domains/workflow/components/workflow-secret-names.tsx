"use client";

import { WorkflowSecretNameSchema } from "busabase-contract/domains/rich-node/types";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { Plus, X } from "lucide-react";
import { useId, useState } from "react";
import { fmt, useCoreI18n } from "../../../i18n";
import { VaultSettingsLink } from "./vault-settings-link";

interface Props {
  value: readonly string[];
  onChange: (secrets: string[]) => void;
}

const MAX_SECRETS = 20;

/**
 * The Vault items a Function step's code reads as `secrets.NAME`. Only the
 * names are saved in the workflow; the values come from the Vault of the person
 * the run acts as, when it runs.
 */
export function WorkflowSecretNames({ value, onChange }: Props) {
  const copy = useCoreI18n().schedules;
  const id = useId();
  const [draft, setDraft] = useState("");
  const name = draft.trim().toUpperCase();
  const invalid = name !== "" && !WorkflowSecretNameSchema.safeParse(name).success;
  const add = () => {
    if (!name || invalid) return;
    if (!value.includes(name)) onChange([...value, name]);
    setDraft("");
  };

  return (
    <div className="grid gap-1.5 text-muted-foreground text-xs" data-workflow-secret-names="">
      <label htmlFor={`${id}-secret`}>{copy.secrets}</label>
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((secret) => (
            <li
              className="inline-flex items-center gap-1 border border-border bg-muted/40 py-0.5 pr-0.5 pl-2 font-mono text-[11px] text-foreground"
              data-workflow-secret-name={secret}
              key={secret}
            >
              {secret}
              <button
                aria-label={fmt(copy.secretsRemove, { name: secret })}
                className="p-0.5 text-muted-foreground hover:text-foreground"
                onClick={() => onChange(value.filter((entry) => entry !== secret))}
                type="button"
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {value.length < MAX_SECRETS ? (
        <div className="flex items-center gap-1.5">
          <Input
            aria-describedby={`${id}-secret-hint`}
            aria-invalid={invalid}
            autoComplete="off"
            className="flex-1 font-mono"
            data-workflow-secret-input=""
            id={`${id}-secret`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                // Inside a form, Enter adds the name instead of saving.
                event.preventDefault();
                add();
              }
            }}
            placeholder="OPENAI_API_KEY"
            spellCheck={false}
            value={draft}
          />
          <Button
            data-workflow-secret-add=""
            disabled={!name || invalid}
            onClick={add}
            size="sm"
            type="button"
            variant="outline"
          >
            <Plus className="size-3.5" />
            {copy.secretsAdd}
          </Button>
        </div>
      ) : null}
      {invalid ? (
        <span className="text-[11px] text-destructive leading-snug" role="alert">
          {copy.secretsInvalid}
        </span>
      ) : null}
      <span className="text-[11px] leading-snug text-muted-foreground/80" id={`${id}-secret-hint`}>
        {copy.secretsHint}
      </span>
      <VaultSettingsLink label={copy.openVault} />
    </div>
  );
}
