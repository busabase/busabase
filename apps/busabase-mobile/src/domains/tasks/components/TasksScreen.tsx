import type { ListTasksInput, TaskVO } from "busabase-contract/domains/tasks/types";
import { sortIntoSections } from "busabase-core/domains/tasks/utils/task-view";
import { useRouter } from "expo-router";
import { ChevronDown, ChevronRight, Plus } from "lucide-react-native";
import { useDeferredValue, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  NativeEmptyState,
  NativeLoadingState,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { TextInput } from "~/components/ui/TextInput";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import { useTaskPage } from "../hooks/use-tasks";
import { TaskListRow } from "./TaskListRow";
import { TaskLoadProblem } from "./TaskParts";

/** One person rarely has more open; whoever does finds the rest by searching. */
const MY_TASKS = 100;
const PAGE_SIZE = 20;
/** The most the server gives at once. */
const MAX_PAGE_SIZE = 100;

function Rows({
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
function PagedRows({ filter }: { filter: ListTasksInput }) {
  const { t } = useI18n();
  const { copy } = useTaskCopy();
  const [pageSize, setPageSize] = useState(PAGE_SIZE);
  const page = useTaskPage({ ...filter, pageSize });
  if (page.isPending) return <NativeLoadingState label={t.common.loading} />;
  if (page.isError) {
    return <TaskLoadProblem error={page.error} onRetry={() => void page.refetch()} />;
  }
  const { items, total } = page.data;
  if (total === 0) return <NativeRow last title={copy.noMatch} />;
  const canShowMore = total > items.length && pageSize < MAX_PAGE_SIZE;
  return (
    <>
      <Rows tasks={items} withMore={canShowMore} />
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

/** Not the viewer's to do, so it is only a line until they want to look. */
function FoldedSection({
  count,
  filter,
  title,
}: {
  count: number;
  filter: ListTasksInput;
  title: string;
}) {
  const tokens = useTokens();
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <NativeSection>
      <NativeRow
        last={!open}
        onPress={() => setOpen(!open)}
        title={`${title} · ${count}`}
        trailing={<Chevron color={tokens.mutedForeground} size={18} />}
      />
      {open ? <PagedRows filter={filter} /> : null}
    </NativeSection>
  );
}

function TasksContent() {
  const { t } = useI18n();
  const tokens = useTokens();
  const router = useRouter();
  const { copy } = useTaskCopy();
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const mine = useTaskPage({ person: "me", pageSize: MY_TASKS });
  // Only how many there are: the rows are read when somebody opens the section.
  const others = useTaskPage({ view: "others", pageSize: 1 }, mine.isSuccess);
  const closed = useTaskPage({ status: "closed", pageSize: 1 }, mine.isSuccess);
  const { needed, waiting, working } = sortIntoSections(mine.data?.items ?? []);
  const isEmpty = mine.data?.total === 0 && others.data?.total === 0 && closed.data?.total === 0;
  const ask = () => router.push("/tasks/new");

  return (
    <DrawerScaffold
      headerAction={
        mine.isSuccess ? (
          <Pressable
            accessibilityLabel={copy.newTask}
            accessibilityRole="button"
            hitSlop={mobile.hitSlop}
            onPress={ask}
          >
            <Plus color={tokens.foreground} size={24} />
          </Pressable>
        ) : undefined
      }
      onRefresh={() => {
        void mine.refetch();
        void others.refetch();
        void closed.refetch();
      }}
      refreshing={mine.isRefetching}
      title={copy.title}
    >
      {mine.isPending ? (
        <NativeLoadingState label={t.common.loading} />
      ) : mine.isError ? (
        <TaskLoadProblem error={mine.error} onRetry={() => void mine.refetch()} />
      ) : isEmpty ? (
        <NativeEmptyState
          actionLabel={copy.newTask}
          description={copy.emptyBody}
          onAction={ask}
          title={copy.emptyTitle}
        />
      ) : (
        <>
          <View style={styles.top}>
            <Text style={[typography.small, { color: tokens.mutedForeground }]}>{copy.intro}</Text>
            <TextInput
              accessibilityLabel={copy.search}
              onChangeText={setSearch}
              placeholder={copy.search}
              returnKeyType="search"
              value={search}
            />
          </View>
          {query ? (
            <NativeSection>
              <PagedRows filter={{ query, status: "all" }} key={query} />
            </NativeSection>
          ) : (
            <>
              <NativeSection caption={`${needed.length}`} title={copy.needsYou}>
                {needed.length > 0 ? (
                  <Rows heading={copy.needsYou} tasks={needed} />
                ) : (
                  <NativeRow last title={copy.nothingWaiting} />
                )}
              </NativeSection>
              {working.length > 0 ? (
                <NativeSection caption={`${working.length}`} title={copy.yours}>
                  <Rows heading={copy.yours} tasks={working} />
                </NativeSection>
              ) : null}
              {waiting.length > 0 ? (
                <NativeSection caption={`${waiting.length}`} title={copy.youWait}>
                  <Rows tasks={waiting} />
                </NativeSection>
              ) : null}
              {others.data?.total ? (
                <FoldedSection
                  count={others.data.total}
                  filter={{ view: "others" }}
                  title={copy.others}
                />
              ) : null}
              {closed.data?.total ? (
                <FoldedSection
                  count={closed.data.total}
                  filter={{ status: "closed" }}
                  title={copy.finished}
                />
              ) : null}
            </>
          )}
        </>
      )}
    </DrawerScaffold>
  );
}

export default function TasksScreen() {
  return (
    <ConnectionGuard>
      <TasksContent />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  top: { gap: spacing[3], marginHorizontal: spacing[5], marginTop: spacing[2] },
});
