"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { useCoreLocale } from "../../../i18n";
import { type PeopleMessages, peopleMessages } from "../../../i18n/people";
import { openTasksOf } from "../utils/describe-person";

export const usePeopleCopy = (): PeopleMessages => peopleMessages[useCoreLocale()];

/** Who somebody is. What is known already is shown until it is there, and when it is not. */
export const usePerson = (orpc: BusabaseQueryUtils, id: string, enabled = true) =>
  useQuery({
    ...orpc.spaces.person.queryOptions({ input: { id } }),
    enabled,
    retry: false,
    staleTime: 60_000,
  });

export const useOpenTaskCount = (orpc: BusabaseQueryUtils, id: string, enabled = true) =>
  useQuery({
    ...orpc.tasks.list.queryOptions({ input: { ...openTasksOf(id), pageSize: 1 } }),
    enabled,
    retry: false,
    staleTime: 30_000,
  }).data?.total;
