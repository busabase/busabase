import type { BaseVO, RecordVO, ViewVO } from "busabase-contract/types";
import { useRef } from "react";
import { useLocation, useSearch } from "wouter";
import { recordDestinations } from "../helpers/record-return";
import { readSourceViewSlug } from "../helpers/source-view-url";

interface Options {
  identity: string;
  record: RecordVO | null;
  base: BaseVO | null;
  source: ViewVO | null;
  preview: boolean;
  canReturn: boolean;
}

export function useRecordTransitions({
  identity,
  record,
  base,
  source,
  preview,
  canReturn,
}: Options) {
  const [, navigate] = useLocation();
  const search = useSearch();
  const opening = useRef<{ scope: string; url: string } | null>(null);
  const edit = useRef<{ scope: string; url: string } | null>(null);
  if (!record) return {};
  const sameBase = record.base.id === base?.id;
  const view = sameBase ? source : null;
  const scope = JSON.stringify([identity, record.base.id, view?.id, record.id]);
  const targets = recordDestinations(
    record.base.slug,
    record.id,
    view?.slug ?? null,
    search,
    !sameBase || (!preview && !view && !!readSourceViewSlug(search)),
  );

  // Only traverse entries created by this dashboard instance for this exact record.
  // A direct link, a reload or a stale view uses the explicit destination.
  const restore = (kind: "edit" | "dialog", target: string) => {
    const previous = kind === "edit" ? edit.current : opening.current;
    if (
      previous?.scope !== scope ||
      window.history.state?.recordSource !== previous.url ||
      window.history.state?.recordTransition !== kind
    ) {
      navigate(target, { replace: true });
      return;
    }
    window.addEventListener(
      "popstate",
      () => {
        if (window.location.href !== previous.url) return;
        // Closing clears the preview; collapsing may need a newly selected layout.
        navigate(target, {
          replace: true,
          state: {
            recordTransition: window.history.state?.recordTransition,
            recordSource: window.history.state?.recordSource,
          },
        });
      },
      { once: true },
    );
    window.history.back();
  };

  const push = (kind: "edit" | "dialog", target: string) => {
    const entry = { scope, url: window.location.href };
    if (kind === "edit") edit.current = entry;
    else opening.current = entry;
    navigate(target, { state: { recordTransition: kind, recordSource: entry.url } });
  };

  return {
    returnLabel: view?.name ?? record.base.name,
    onReturn: canReturn ? () => restore("dialog", targets.collection) : undefined,
    onTogglePresentation: preview
      ? () => push("dialog", targets.page)
      : canReturn
        ? () => restore("dialog", targets.dialog)
        : undefined,
    onPageEdit: () => push("edit", targets.edit),
    onPageRead: () => restore("edit", targets.page),
  };
}
