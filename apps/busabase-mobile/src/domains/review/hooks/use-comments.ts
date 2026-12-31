import { skipToken, useQuery } from "@tanstack/react-query";
import type { CommentSubjectType } from "busabase-contract/types";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";

/** The comments on one thing: read once, however many parts of the screen show them. */
export const useComments = (subjectType: CommentSubjectType, subjectId: string) => {
  const buda = useBusabaseOrpc();
  return useQuery(
    buda
      ? buda.orpc.comments.list.queryOptions({ input: { subjectType, subjectId } })
      : { queryKey: ["no-connection", "comments", subjectType, subjectId], queryFn: skipToken },
  );
};
