import type { ListTasksInput, TaskVO } from "busabase-contract/domains/tasks/types";
import { localDay, sortIntoSections } from "busabase-core/domains/tasks/utils/task-view";
import { useLocalSearchParams, useRouter } from "expo-router";
import { CalendarDays, List, Plus } from "lucide-react-native";
import { type ReactNode, useDeferredValue, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  NativeEmptyState,
  NativeLoadingState,
  NativeRow,
  NativeSection,
  NativeSegmentedControl,
} from "~/components/native-screen";
import { TextInput } from "~/components/ui/TextInput";
import { PersonalCalendar } from "~/domains/personal-tasks/components/PersonalCalendar";
import { PersonalTasks } from "~/domains/personal-tasks/components/PersonalTasks";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { mobile, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useTaskCopy } from "../hooks/use-task-copy";
import { useTaskPage } from "../hooks/use-tasks";
import { SpaceCalendar } from "./SpaceCalendar";
import { TaskFold } from "./TaskFold";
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
function PagedRows({ filter, heading }: { filter: ListTasksInput; heading?: string }) {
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
      <Rows heading={heading} tasks={items} withMore={canShowMore} />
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

type Tab = "space" | "personal";
type Layout = "list" | "calendar";

interface TabProps {
  tabs: ReactNode;
  layout: Layout;
  /** The other way of looking at them, for the top of the screen. */
  switcher: ReactNode;
}

function TasksContent() {
  // This screen stays mounted. What it shows is in its address, so that a link to
  // the calendar works again after somebody went back to the list.
  const params = useLocalSearchParams<{ tab?: string; layout?: string }>();
  const router = useRouter();
  const tab: Tab = params.tab === "personal" ? "personal" : "space";
  const layout: Layout = params.layout === "calendar" ? "calendar" : "list";
  const { copy } = useTaskCopy();
  const tabs = (
    <View style={styles.tabs}>
      <NativeSegmentedControl
        onChange={(chosen) => router.setParams({ tab: chosen })}
        options={[
          { label: copy.tabSpace, value: "space" },
          { label: copy.tabPersonal, value: "personal" },
        ]}
        value={tab}
      />
    </View>
  );
  const tokens = useTokens();
  const other = layout === "list" ? "calendar" : "list";
  const Icon = other === "list" ? List : CalendarDays;
  const switcher = (
    <Pressable
      accessibilityLabel={other === "list" ? copy.layoutList : copy.layoutCalendar}
      accessibilityRole="button"
      hitSlop={mobile.hitSlop}
      onPress={() => router.setParams({ layout: other })}
    >
      <Icon color={tokens.foreground} size={22} />
    </Pressable>
  );
  const Shown = tab === "space" ? SpaceTasks : PersonalTab;
  return <Shown layout={layout} switcher={switcher} tabs={tabs} />;
}

function PersonalTab({ layout, switcher, tabs }: TabProps) {
  const tokens = useTokens();
  const { copy } = useTaskCopy();
  return (
    <DrawerScaffold headerAction={switcher} title={copy.title}>
      {tabs}
      <Text style={[typography.small, styles.intro, { color: tokens.mutedForeground }]}>
        {copy.personalIntro}
      </Text>
      {layout === "calendar" ? <PersonalCalendar /> : <PersonalTasks />}
    </DrawerScaffold>
  );
}

function SpaceTasks({ layout, switcher, tabs }: TabProps) {
  const { t } = useI18n();
  const tokens = useTokens();
  const router = useRouter();
  const { copy } = useTaskCopy();
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const mine = useTaskPage({ person: "me", pageSize: MY_TASKS });
  const nobody = useTaskPage({ view: "unassigned", pageSize: 1 }, mine.isSuccess);
  // Only how many there are: the rows are read when somebody opens the section.
  const others = useTaskPage({ view: "others", pageSize: 1 }, mine.isSuccess);
  const closed = useTaskPage({ status: "closed", pageSize: 1 }, mine.isSuccess);
  const { needed, waiting, working } = sortIntoSections(mine.data?.items ?? []);
  const isEmpty =
    [mine, others, closed].every(({ data }) => data?.total === 0) &&
    // A server from before these knows none.
    (nobody.isError || nobody.data?.total === 0);
  const [day, setDay] = useState(() => localDay(new Date()));
  // From the calendar it is for the day they look at, unless that is over.
  const ask = () =>
    router.push(
      layout === "calendar" && day >= localDay(new Date())
        ? { pathname: "/tasks/new", params: { dueDate: day } }
        : "/tasks/new",
    );

  return (
    <DrawerScaffold
      headerAction={
        mine.isSuccess ? (
          <View style={styles.actions}>
            {isEmpty && layout === "list" ? null : switcher}
            <Pressable
              accessibilityLabel={copy.newTask}
              accessibilityRole="button"
              hitSlop={mobile.hitSlop}
              onPress={ask}
            >
              <Plus color={tokens.foreground} size={24} />
            </Pressable>
          </View>
        ) : undefined
      }
      onRefresh={() => {
        void mine.refetch();
        void nobody.refetch();
        void others.refetch();
        void closed.refetch();
      }}
      refreshing={mine.isRefetching}
      title={copy.title}
    >
      {tabs}
      {mine.isPending ? (
        <NativeLoadingState label={t.common.loading} />
      ) : mine.isError ? (
        <TaskLoadProblem error={mine.error} onRetry={() => void mine.refetch()} />
      ) : isEmpty && layout === "list" ? (
        <NativeEmptyState
          actionLabel={copy.newTask}
          description={copy.emptyBody}
          onAction={ask}
          title={copy.emptyTitle}
        />
      ) : layout === "calendar" ? (
        <SpaceCalendar day={day} onDay={setDay} />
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
              {nobody.data?.total ? (
                <NativeSection caption={`${nobody.data.total}`} title={copy.nobody}>
                  <PagedRows filter={{ view: "unassigned" }} heading={copy.unassigned} />
                </NativeSection>
              ) : null}
              {others.data?.total ? (
                <TaskFold count={others.data.total} title={copy.others}>
                  <PagedRows filter={{ view: "others" }} />
                </TaskFold>
              ) : null}
              {closed.data?.total ? (
                <TaskFold count={closed.data.total} title={copy.finished}>
                  <PagedRows filter={{ status: "closed" }} />
                </TaskFold>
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
  actions: { alignItems: "center", flexDirection: "row", gap: spacing[4] },
  intro: { marginHorizontal: spacing[5], marginTop: spacing[2] },
  tabs: { marginTop: spacing[2] },
  top: { gap: spacing[3], marginHorizontal: spacing[5], marginTop: spacing[2] },
});
