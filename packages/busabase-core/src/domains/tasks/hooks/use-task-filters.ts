"use client";

import { useSearchParams } from "../../dashboard/hooks/use-search-params";

export const TASK_STATUSES = ["open", "closed"] as const;
export type TaskStatusFilter = (typeof TASK_STATUSES)[number];

const PERSON = "taskPerson";
const STATUS = "taskStatus";

/** Whose tasks, and whether they are finished. Null for either shows all of them. */
export function useTaskFilters() {
  const { params, setParams } = useSearchParams();
  return {
    person: params.get(PERSON) || null,
    status: TASK_STATUSES.find((status) => status === params.get(STATUS)) ?? null,
    setPerson: (person: string | null) => setParams({ [PERSON]: person }),
    setStatus: (status: TaskStatusFilter | null) => setParams({ [STATUS]: status }),
    clear: () => setParams({ [PERSON]: null, [STATUS]: null }),
  };
}
