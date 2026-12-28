import { fill, isTaskClosed } from "busabase-core/domains/tasks/utils/task-view";
import { useRouter } from "expo-router";
import { UserRoundPlus } from "lucide-react-native";
import { useState } from "react";
import { NativeRow, NativeSection } from "~/components/native-screen";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import { type TaskContent, useTaskPage } from "../hooks/use-tasks";
import { TaskListRow } from "./TaskListRow";

/** Beside content there is room for what matters now; the task page has the rest. */
const SHOWN = 20;

interface ContentTasksProps {
  content: TaskContent & { name?: string };
}

/** The tasks on a page or a record, open ones first, and asking for another. */
export function ContentTasks({ content }: ContentTasksProps) {
  const tokens = useTokens();
  const router = useRouter();
  const { copy } = useTaskCopy();
  const { name, nodeId, recordId } = content;
  const page = useTaskPage({
    ...(recordId ? { recordId } : { nodeId }),
    status: "all",
    pageSize: SHOWN,
  });
  const [showsFinished, setShowsFinished] = useState(false);
  // Nothing to offer until this server has answered that it knows tasks.
  if (!page.data) return null;
  const open = page.data.items.filter((task) => !isTaskClosed(task));
  const finished = page.data.items.filter(isTaskClosed);
  const renderRow = (task: (typeof open)[number]) => (
    <TaskListRow
      hidePlace={(task.place?.recordId ?? null) === (recordId ?? null)}
      key={task.id}
      task={task}
    />
  );
  return (
    <NativeSection caption={open.length > 0 ? `${open.length}` : undefined} title={copy.title}>
      {open.map(renderRow)}
      {finished.length > 0 ? (
        <NativeRow
          onPress={() => setShowsFinished(!showsFinished)}
          title={fill(copy.finishedHere, { count: finished.length })}
        />
      ) : null}
      {showsFinished ? finished.map(renderRow) : null}
      <NativeRow
        last
        leading={<UserRoundPlus color={tokens.mutedForeground} size={18} />}
        onPress={() =>
          router.push({
            pathname: "/tasks/new",
            params: {
              ...(recordId ? { recordId } : { nodeId }),
              ...(name ? { name } : {}),
            },
          })
        }
        title={copy.askHere}
      />
    </NativeSection>
  );
}
