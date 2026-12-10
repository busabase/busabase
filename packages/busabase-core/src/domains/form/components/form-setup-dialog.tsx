"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { Button } from "kui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "kui/dialog";
import { useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { localizeCoreErrorMessage } from "../../../i18n/localize-error";
import {
  FormBaseBindingPicker,
  type FormBindingDraft,
  toFormBindings,
} from "./form-base-binding-picker";
import { FormDetailsFields } from "./form-details-settings";

interface FormSetupDialogProps {
  orpc: BusabaseQueryUtils;
  /** The resolved Form node id. Unlike reads, `forms.create` does not accept a slug. */
  nodeId: string;
  nodeName: string;
  nodeDescription?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: () => void;
}

/**
 * Bind an existing, unconfigured Form node to a Base — the way OUT of
 * "Form not set up yet".
 *
 * Deliberately NOT a `SplitSubmitButton`: `forms.create` takes no `autoMerge`
 * and `createForm` is a direct, owner-managed insert (the same shape
 * `forms.update` already uses from the share dialog), so there is no pending
 * ChangeRequest branch to offer and no `/inbox/{id}` to route to. Offering a
 * "propose for review" option that the endpoint cannot honour would be a lie
 * about what the button does.
 */
export function FormSetupDialog({
  orpc,
  nodeId,
  nodeName,
  nodeDescription = "",
  open,
  onOpenChange,
  onCreated,
}: FormSetupDialogProps) {
  const messages = useCoreI18n();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<FormBindingDraft>({ targetBaseId: "", fieldSlugs: [] });
  const [details, setDetails] = useState<{ name: string; description: string } | null>(null);
  const formDetails = details ?? { name: nodeName, description: nodeDescription };
  const [configurationValid, setConfigurationValid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = useMutation(orpc.forms.create.mutationOptions());

  const close = (next: boolean) => {
    if (!next) {
      setDraft({ targetBaseId: "", fieldSlugs: [] });
      setDetails(null);
      setConfigurationValid(false);
      setError(null);
      create.reset();
    }
    onOpenChange(next);
  };

  const submit = async () => {
    if (!configurationValid || !formDetails.name.trim()) return;
    if (!draft.targetBaseId) {
      setError(messages.form.targetBaseRequired);
      return;
    }
    if (draft.fieldSlugs.length === 0) {
      setError(messages.form.collectFieldsRequired);
      return;
    }
    setError(null);
    try {
      await create.mutateAsync({
        nodeId,
        targetBaseId: draft.targetBaseId,
        name: formDetails.name.trim(),
        description: formDetails.description,
        bindings: toFormBindings(draft),
      });
      // The empty state and the rendered form are the same component reading the
      // same query, so invalidating flips one into the other in place — no reload.
      await queryClient.invalidateQueries({
        queryKey: orpc.forms.getByNode.key({ input: { nodeId } }),
      });
      onCreated?.();
      close(false);
    } catch (caught) {
      // `FORM_ALREADY_EXISTS` and the `Requires manage access…` refusals arrive
      // as raw English server strings; this is the shared mapper that turns the
      // ones we have copy for into the reader's language.
      setError(
        localizeCoreErrorMessage(
          messages,
          caught instanceof Error ? caught.message : messages.form.setUpFailed,
        ),
      );
    }
  };

  return (
    <Dialog onOpenChange={close} open={open}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{messages.form.setUpTitle}</DialogTitle>
          <DialogDescription>{messages.form.setUpDescription}</DialogDescription>
        </DialogHeader>

        <FormDetailsFields disabled={create.isPending} value={formDetails} onChange={setDetails} />

        <FormBaseBindingPicker
          disabled={create.isPending}
          idPrefix="form-setup"
          onChange={(next) => {
            setDraft(next);
            setError(null);
          }}
          orpc={orpc}
          onValidityChange={setConfigurationValid}
          value={draft}
        />

        {error ? <p className="text-destructive text-sm">{error}</p> : null}

        <DialogFooter className="flex-col gap-2 sm:flex-row">
          <Button disabled={create.isPending} onClick={() => close(false)} variant="outline">
            {messages.common.cancel}
          </Button>
          <Button
            disabled={
              create.isPending ||
              !configurationValid ||
              !draft.targetBaseId ||
              !formDetails.name.trim()
            }
            onClick={() => void submit()}
          >
            {create.isPending ? messages.form.setUpSaving : messages.form.setUpSubmit}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
