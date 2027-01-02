import type { ListTasksInput, TaskVO } from "busabase-contract/domains/tasks/types";
import { useState } from "react";
import { NativeLoadingState, NativeRow } from "~/components/native-screen";
import { useI18n } from "~/i18n";
import { useTaskCopy } from "../hooks/use-task-copy";
import { useTaskPage } from "../hooks/use-tasks";
import { TaskListRow } from "./TaskListRow";
import { TaskLoadProblem } from "./TaskParts";

const PAGE_SIZE = 20;
/** The most the server gives at once. */
const MAX_PAGE_SIZE = 100;

export function TaskRows({
  heading,
  tasks,
  withMore = false,
}: {
  heading?: string;
  tasks: readonly TaskVO[];
  /** Something follows the last one. */
  withMore?: boolean;
}) {
  return tasks.map((task, index) => (
    <TaskListRow
      heading={heading}
      key={task.id}
      last={!withMore && index === tasks.length - 1}
      task={task}
    />
  ));
}

/** Rows read a few at a time, more of them when somebody asks. */
export function PagedTaskRows({
  empty,
  filter,
  heading,
}: {
  /** What to say when there are none. */
  empty?: string;
  filter: ListTasksInput;
  heading?: string;
}) {
  const { t } = useI18n();
  const { copy } = useTaskCopy();
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const page = useTaskPage({ ...filter, pageSize });
  if (page.isPending) return <NativeLoadingState label={t.common.loading} />;
  if (page.isError) {
    return <TaskLoadProblem error={page.error} onRetry={() => void page.refetch()} />;
  }
  const { items, total } = page.data;
  if (total === 0) return <NativeRow last title={empty ?? copy.noMatch} />;
  const canShowMore = total > items.length && pageSize < MAX_PAGE_SIZE;
  return (
    <>
      <TaskRows heading={heading} tasks={items} withMore={canShowMore} />
      {canShowMore ? (
        <NativeRow
          last
          meta={`${items.length} / ${total}`}
          onPress={() => setPageSize(MAX_PAGE_SIZE)}
          title={t.tasks.showMore}
        />
      ) : null}
    </>
  );
}
