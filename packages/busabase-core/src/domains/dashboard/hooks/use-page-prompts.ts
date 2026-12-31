"use client";

import { useCallback, useEffect, useMemo, useReducer } from "react";
import { useCoreI18n, useCoreLocale, useCoreProductName } from "../../../i18n";
import {
  buildPagePrompts,
  type PagePromptContext,
  type PagePrompts,
  promptPageNames,
} from "../page-prompts/build";
import { loadedPagePromptCopy, loadPagePromptCopy } from "../page-prompts/load";

/**
 * A page's prompts in the reader's language, `null` until that language's file is here. `load`
 * asks for the file again after a failed download, and does nothing once it is here.
 */
export const usePagePrompts = ({
  page,
  path,
  title,
  spaceId,
}: Omit<PagePromptContext, "product">): { prompts: PagePrompts | null; load: () => void } => {
  const locale = useCoreLocale();
  const messages = useCoreI18n();
  const product = useCoreProductName();
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const load = useCallback(() => {
    if (loadedPagePromptCopy(locale)) return;
    loadPagePromptCopy(locale).then(redraw, () => {
      // The dialog keeps its loading line; opening it again tries again.
    });
  }, [locale]);
  useEffect(() => {
    load();
  }, [load]);
  const copy = loadedPagePromptCopy(locale);
  const prompts = useMemo(
    () =>
      copy
        ? buildPagePrompts({ page, path, title, spaceId, product }, copy, promptPageNames(messages))
        : null,
    [copy, messages, page, path, product, spaceId, title],
  );
  return { prompts, load };
};
