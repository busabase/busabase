"use client";

import { toast } from "sonner";
import { useLocation } from "wouter";
import { waitingMessages } from "../../../i18n/waiting";
import { isAlreadyTaken } from "../utils/task-view";
import { useTaskCopy } from "./use-task-copy";

/** A task taken from a list leaves that list, also when somebody else took it: say which it was. */
export function useTakenNotice() {
  const [, navigate] = useLocation();
  const { copy, locale, whyFailed } = useTaskCopy();
  return {
    sayTaken: ({ id, title }: { id: string; title: string }) => {
      toast.success(copy.workingYou, {
        description: title,
        action: { label: waitingMessages[locale].look, onClick: () => navigate(`/tasks/${id}`) },
      });
    },
    sayMissed: (error: unknown, title: string) => {
      if (isAlreadyTaken(error)) toast.error(whyFailed(error), { description: title });
    },
  };
}
