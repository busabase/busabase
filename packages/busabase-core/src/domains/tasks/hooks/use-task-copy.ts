"use client";

import type { UserRefVO } from "busabase-contract/types";
import { useMemo } from "react";
import { useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { taskMessages } from "../../../i18n/tasks";
import { formatUserRefLabel } from "../../dashboard/helpers/format";
import { explainTaskRefusal } from "../utils/task-view";

/** The server broke: its own words for that are English and say nothing. */
const isServerFault = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "INTERNAL_SERVER_ERROR";

/** The words about tasks, and the two things every task screen says with them. */
export function useTaskCopy() {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  return useMemo(() => {
    const copy = taskMessages[locale];
    return {
      copy,
      locale,
      nameOf: (user: UserRefVO | null) => formatUserRefLabel(user, user?.id, messages),
      whyFailed: (error: unknown, otherwise: string = copy.failed) =>
        explainTaskRefusal(error, copy) ??
        (isServerFault(error) ? otherwise : presentCoreError(messages, locale, error, otherwise)),
    };
  }, [locale, messages]);
}
