import type { UserRefVO } from "busabase-contract/types";
import { formatUserRefLabel } from "busabase-core/dashboard/format";
import { coreMessagesEn } from "busabase-core/i18n/messages";
import { type PeopleMessages, peopleMessages } from "busabase-core/i18n/people";
// Loading a language also registers the words above in it.
import { dashboardZhCN } from "busabase-core/i18n/zh-CN";
import { useMemo } from "react";
import { type Locale, useI18n } from "~/i18n";

export interface PeopleCopy {
  copy: PeopleMessages;
  locale: Locale;
  /** What somebody is called, as on the web. The id is for whoever the server could not name. */
  nameOf: (user: UserRefVO | null | undefined, id?: string) => string;
}

/** The same words about people as the web pages, in the app's language. */
export function usePeopleCopy(): PeopleCopy {
  const { locale } = useI18n();
  return useMemo(() => {
    const messages = locale === "zh-CN" ? dashboardZhCN : coreMessagesEn;
    return {
      copy: peopleMessages[locale],
      locale,
      nameOf: (user, id = user?.id) => formatUserRefLabel(user, id, messages),
    };
  }, [locale]);
}
