"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type {
  AirAppSiteAddressVO,
  AirAppSiteStateVO,
} from "busabase-contract/domains/airapp/contract";
import {
  AIRAPP_SITE_SLUG_MIN_LENGTH,
  airAppSiteSlugSchema,
} from "busabase-contract/domains/airapp/contract";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { Label } from "kui/label";
import { Check, Loader2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import { fmt, useCoreI18n } from "../../../i18n";
import { useHasSitePublishAccess } from "../hooks/use-site-publish-access";

/** Long enough to finish a word, short enough that the answer feels immediate. */
const CHECK_DELAY_MS = 400;

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A pasted whole address counts as its name: `https://haoke.busabase.app/` is `haoke`. */
export const siteSlugFromInput = (input: string, suffix: string): string => {
  const name = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  return name.endsWith(`.${suffix}`) ? name.slice(0, -suffix.length - 1) : name;
};

/** Choosing the name in `<name>.busabase.app`, beside the address the site was given. */
export function AirAppSiteAddress({
  orpc,
  nodeId,
  state,
  enabled = true,
}: {
  orpc: BusabaseQueryUtils;
  nodeId: string;
  state: AirAppSiteStateVO;
  enabled?: boolean;
}) {
  const options = orpc.airapps.siteAddress.queryOptions({ input: { nodeId } });
  const address = useQuery({ ...options, enabled, staleTime: 0, retry: false });
  // A deployment without short addresses, or an older server, just keeps the address above.
  if (!address.data?.available || !address.data.suffix) return null;
  return (
    <AirAppSiteAddressForm
      // Starts over from what is saved, here or by a teammate or an agent.
      key={address.data.slug ?? ""}
      nodeId={nodeId}
      orpc={orpc}
      state={state}
      suffix={address.data.suffix}
      value={address.data}
    />
  );
}

function AirAppSiteAddressForm({
  orpc,
  nodeId,
  state,
  suffix,
  value,
}: {
  orpc: BusabaseQueryUtils;
  nodeId: string;
  state: AirAppSiteStateVO;
  suffix: string;
  value: AirAppSiteAddressVO;
}) {
  const messages = useCoreI18n();
  const copy = messages.airapp.site.shortAddress;
  const id = useId();
  const client = useQueryClient();
  const hasPublishAccess = useHasSitePublishAccess();
  const [name, setName] = useState(value.slug ?? "");
  const [checkedName, setCheckedName] = useState("");
  const [confirming, setConfirming] = useState<"change" | "remove" | null>(null);

  const canPublish = state.engine === "available" && !state.publicationLock;
  const canChange = canPublish && hasPublishAccess && state.liveVersion !== null;
  const unchanged = name === (value.slug ?? "");
  const tooShort = name.length < AIRAPP_SITE_SLUG_MIN_LENGTH;
  const wellFormed = airAppSiteSlugSchema.safeParse(name).success;

  useEffect(() => {
    const timer = setTimeout(() => setCheckedName(name), CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [name]);
  const check = useQuery({
    ...orpc.airapps.siteCheckAddress.queryOptions({ input: { nodeId, slug: checkedName } }),
    enabled: canChange && !unchanged && wellFormed && checkedName === name,
    staleTime: 0,
    retry: false,
  });
  const answer = checkedName === name ? check.data : undefined;

  const save = useMutation({
    mutationFn: (slug: string | null) =>
      slug === null
        ? orpc.airapps.siteClearAddress.call({ nodeId })
        : orpc.airapps.siteSetAddress.call({ nodeId, slug }),
    onSuccess: async (next, slug) => {
      toast.success(slug === null ? copy.removed : copy.saved);
      client.setQueryData(
        orpc.airapps.siteAddress.queryOptions({ input: { nodeId } }).queryKey,
        next,
      );
      // Everything that shows this website's address reads it from its state.
      await client.invalidateQueries({
        queryKey: orpc.airapps.siteState.queryOptions({ input: { nodeId } }).queryKey,
      });
    },
    // Somebody may have taken the name since it was checked.
    onError: () => void check.refetch(),
  });

  const nextAddress = `${name}.${suffix}`;
  const currentAddress = `${value.slug}.${suffix}`;
  const canSave = canChange && !unchanged && answer?.available === true && !save.isPending;
  const problem =
    // A name still being started is not wrong yet; the status line says what it needs.
    unchanged || tooShort || !canChange
      ? null
      : !wellFormed
        ? copy.invalid
        : answer?.reason
          ? copy[answer.reason]
          : check.isError
            ? copy.checkFailed
            : save.isError
              ? errorMessage(save.error)
              : null;
  const checking = canChange && !unchanged && wellFormed && !answer && !check.isError;
  const lockedNote = canChange
    ? null
    : !canPublish
      ? copy.planLocked
      : !hasPublishAccess
        ? messages.airapp.site.publish.ownerOrAdminRequired
        : copy.publishFirst;

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="min-w-0 space-y-2"
      data-airapp-site-short-address={value.slug ?? ""}
    >
      <h3 className="font-medium text-foreground text-sm" id={`${id}-title`}>
        {copy.title}
      </h3>
      <form
        className="space-y-2"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSave) return;
          // The first name replaces nothing. A later one cuts off links already shared.
          if (value.slug) setConfirming("change");
          else save.mutate(name);
        }}
      >
        <Label className="sr-only" htmlFor={`${id}-name`}>
          {copy.nameLabel}
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="flex min-w-0 flex-1 basis-60 items-center rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring"
            dir="ltr"
          >
            <Input
              aria-describedby={`${id}-status`}
              aria-invalid={Boolean(problem)}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect="off"
              className="min-w-0 flex-1 border-0 bg-transparent pe-1 text-base shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 sm:text-sm"
              data-airapp-site-short-address-input=""
              disabled={!canChange || save.isPending}
              id={`${id}-name`}
              maxLength={253}
              onChange={(event) => {
                setName(siteSlugFromInput(event.target.value, suffix));
                setConfirming(null);
                save.reset();
              }}
              placeholder={copy.placeholder}
              spellCheck={false}
              value={name}
            />
            <span className="shrink-0 pe-3 text-muted-foreground text-sm">.{suffix}</span>
          </div>
          <Button disabled={!canSave || confirming !== null} size="sm" type="submit">
            {save.isPending && save.variables !== null ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            ) : null}
            {save.isPending && save.variables !== null ? copy.saving : copy.save}
          </Button>
          {value.slug ? (
            <Button
              className="text-muted-foreground"
              disabled={save.isPending || confirming !== null}
              onClick={() => {
                save.reset();
                setConfirming("remove");
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              {copy.remove}
            </Button>
          ) : null}
        </div>
        <p
          aria-live="polite"
          className={`flex items-start gap-1.5 break-words text-xs ${
            problem ? "text-destructive" : "text-muted-foreground"
          }`}
          data-airapp-site-short-address-status={
            problem
              ? "problem"
              : answer?.available && !unchanged
                ? "free"
                : checking
                  ? "checking"
                  : "idle"
          }
          id={`${id}-status`}
        >
          {problem ? (
            problem
          ) : lockedNote ? (
            lockedNote
          ) : checking ? (
            copy.checking
          ) : answer?.available && !unchanged ? (
            <>
              <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
              {fmt(copy.free, { address: nextAddress })}
            </>
          ) : name && tooShort ? (
            copy.invalid
          ) : value.slug && unchanged ? null : (
            copy.hint
          )}
        </p>
      </form>
      {confirming ? (
        <div className="space-y-2" data-airapp-site-short-address-confirm={confirming}>
          <p className="break-words text-foreground text-xs">
            {confirming === "change"
              ? fmt(copy.changeConfirm, { address: currentAddress, next: nextAddress })
              : fmt(copy.removeConfirm, { address: currentAddress })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={save.isPending || (confirming === "change" && !canSave)}
              onClick={() => save.mutate(confirming === "change" ? name : null)}
              size="sm"
              type="button"
              variant="destructive"
            >
              {save.isPending ? (
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              ) : null}
              {confirming === "change" ? copy.confirmChange : copy.confirmRemove}
            </Button>
            <Button
              disabled={save.isPending}
              onClick={() => {
                setConfirming(null);
                save.reset();
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              {messages.common.cancel}
            </Button>
          </div>
          {confirming === "remove" && save.isError ? (
            <p className="break-words text-destructive text-xs" role="alert">
              {errorMessage(save.error)}
            </p>
          ) : null}
        </div>
      ) : null}
      {value.slug && value.generatedAddress ? (
        <p
          className="break-words text-muted-foreground text-xs"
          data-airapp-site-original-address=""
        >
          {fmt(copy.originalKept, { address: value.generatedAddress })}
        </p>
      ) : null}
    </section>
  );
}
