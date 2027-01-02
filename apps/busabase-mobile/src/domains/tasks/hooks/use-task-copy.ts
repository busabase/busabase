import { explainTaskRefusal, type NameOf } from "busabase-core/domains/tasks/utils/task-view";
import { type TaskMessages, taskMessages } from "busabase-core/i18n/tasks";
import { useMemo } from "react";
import { usePeopleCopy } from "~/domains/people/hooks/use-people-copy";
import type { Locale } from "~/i18n";

export interface TaskCopy {
  copy: TaskMessages;
  locale: Locale;
  nameOf: NameOf;
  whyFailed: (error: unknown, otherwise?: string) => string;
}

/** The same words about tasks as the web pages, in the app's language. */
export function useTaskCopy(): TaskCopy {
  const { locale, nameOf } = usePeopleCopy();
  return useMemo(() => {
    const copy = taskMessages[locale];
    return {
      copy,
      locale,
      // Of the person alone: it is given to `map`, which passes more.
      nameOf: (user) => nameOf(user),
      whyFailed: (error, otherwise = copy.failed) => explainTaskRefusal(error, copy) ?? otherwise,
    };
  }, [locale, nameOf]);
}
