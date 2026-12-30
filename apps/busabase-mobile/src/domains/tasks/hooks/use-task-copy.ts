import { formatUserRefLabel } from "busabase-core/dashboard/format";
import { explainTaskRefusal, type NameOf } from "busabase-core/domains/tasks/utils/task-view";
import { coreMessagesEn } from "busabase-core/i18n/messages";
import { type TaskMessages, taskMessages } from "busabase-core/i18n/tasks";
// Loading a language also registers the words above in it.
import { dashboardZhCN } from "busabase-core/i18n/zh-CN";
import { useMemo } from "react";
import { type Locale, useI18n } from "~/i18n";

export interface TaskCopy {
  copy: TaskMessages;
  locale: Locale;
  nameOf: NameOf;
  whyFailed: (error: unknown, otherwise?: string) => string;
}

/** The same words about tasks as the web pages, in the app's language. */
export function useTaskCopy(): TaskCopy {
  const { locale } = useI18n();
  return useMemo(() => {
    const copy = taskMessages[locale];
    const messages = locale === "zh-CN" ? dashboardZhCN : coreMessagesEn;
    return {
      copy,
      locale,
      nameOf: (user) => formatUserRefLabel(user, user?.id, messages),
      whyFailed: (error, otherwise = copy.failed) => explainTaskRefusal(error, copy) ?? otherwise,
    };
  }, [locale]);
}
