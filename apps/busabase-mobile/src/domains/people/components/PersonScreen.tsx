import { keepPreviousData, skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChangeRequestVO } from "busabase-contract/types";
import { describePlace, openTasksOf } from "busabase-core/domains/people/describe-person";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { isMissingRouteError } from "~/api/mobile-api-compat";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import {
  NativeActionBar,
  NativeEmptyState,
  NativeErrorState,
  NativeLoadingState,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { ChangeRequestCard } from "~/domains/review/components/ChangeRequestCard";
import { PagedTaskRows } from "~/domains/tasks/components/PagedTaskRows";
import { BackButton } from "~/domains/workspace/components/BackButton";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useMobileQueryRecovery } from "~/domains/workspace/hooks/use-mobile-query-recovery";
import { useI18n } from "~/i18n";
import { spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { usePeopleCopy } from "../hooks/use-people-copy";
import { usePerson, useViewerId } from "../hooks/use-person";
import { PersonAvatar } from "./PersonAvatar";
import { askHref } from "./PersonCard";

const CHANGES_AT_ONCE = 10;
const MOST_CHANGES = 100;

function LatestChanges({ id }: { id: string }) {
  const { t } = useI18n();
  const { copy } = usePeopleCopy();
  const router = useRouter();
  const buda = useBusabaseOrpc();
  const [limit, setLimit] = useState(CHANGES_AT_ONCE);
  const options = buda?.orpc.changeRequests.list.queryOptions({
    input: { limit, submittedBy: id },
  });
  useMobileQueryRecovery(options ? [options.queryKey] : []);
  const query = useQuery<{ changeRequests: ChangeRequestVO[]; nextCursor?: string | null }>({
    ...(options ?? { queryKey: ["no-connection", "changes"], queryFn: skipToken }),
    placeholderData: keepPreviousData,
  });
  if (query.isPending) return <NativeLoadingState label={t.common.loading} />;
  if (query.isError) {
    return <NativeErrorState message={query.error.message} onRetry={() => void query.refetch()} />;
  }
  const { changeRequests, nextCursor } = query.data;
  if (changeRequests.length === 0) return <NativeRow last title={copy.noChanges} />;
  const canShowMore = Boolean(nextCursor) && limit < MOST_CHANGES;
  return (
    <>
      {changeRequests.map((changeRequest, index) => (
        <ChangeRequestCard
          changeRequest={changeRequest}
          key={changeRequest.id}
          last={!canShowMore && index === changeRequests.length - 1}
          onPress={() =>
            router.push({ pathname: "/change-requests/[id]", params: { id: changeRequest.id } })
          }
        />
      ))}
      {canShowMore ? (
        <NativeRow
          disabled={query.isFetching}
          last
          onPress={() => setLimit(Math.min(limit + CHANGES_AT_ONCE * 2, MOST_CHANGES))}
          title={t.tasks.showMore}
        />
      ) : null}
    </>
  );
}

/** Who somebody is, what they have to do and what they changed last. */
function PersonContent({ id }: { id: string }) {
  const { t } = useI18n();
  const tokens = useTokens();
  const router = useRouter();
  const buda = useBusabaseOrpc();
  const queryClient = useQueryClient();
  const viewerId = useViewerId();
  const { copy, nameOf } = usePeopleCopy();
  const query = usePerson(id);
  const person = query.data;
  const name = person ? nameOf(person) : "";
  const quiet = { color: tokens.mutedForeground };
  const place = person ? describePlace(person, copy) : "";
  const email = person?.email && person.email !== person.name ? person.email : null;
  const refresh = () => {
    void query.refetch();
    void queryClient.invalidateQueries({ queryKey: buda?.orpc.tasks.list.key() });
    void queryClient.invalidateQueries({ queryKey: buda?.orpc.changeRequests.list.key() });
  };
  return (
    <DrawerScaffold
      footer={
        person && !person.formerMember && id !== viewerId ? (
          <NativeActionBar>
            <Button fullWidth label={copy.ask} onPress={() => router.push(askHref(id))} />
          </NativeActionBar>
        ) : undefined
      }
      headerLeading={<BackButton otherwise="/drawer/home" />}
      onRefresh={refresh}
      refreshing={query.isRefetching}
      title={name || copy.roleMember}
      titleNumberOfLines={2}
    >
      {person ? (
        <>
          <View style={styles.head}>
            <PersonAvatar label={name} size={56} user={person} />
            <View style={styles.words}>
              {place ? <Text style={[typography.body, quiet]}>{place}</Text> : null}
              {email ? (
                <Text
                  accessibilityRole="link"
                  onPress={() => void Linking.openURL(`mailto:${email}`)}
                  style={[typography.small, quiet]}
                >
                  {email}
                </Text>
              ) : null}
            </View>
          </View>
          <NativeSection title={copy.tasksTitle}>
            <PagedTaskRows empty={copy.noTasks} filter={openTasksOf(id)} />
          </NativeSection>
          <NativeSection title={copy.changesTitle}>
            <LatestChanges id={id} />
          </NativeSection>
          <Text style={[typography.small, styles.hint, quiet]}>{copy.onlyYours}</Text>
        </>
      ) : query.isPending ? (
        <NativeLoadingState label={t.common.loading} />
      ) : isMissingRouteError(query.error) ? (
        <NativeEmptyState description={copy.notFoundBody} title={copy.notFound} />
      ) : (
        <NativeErrorState message={copy.loadFailed} onRetry={() => void query.refetch()} />
      )}
    </DrawerScaffold>
  );
}

export default function PersonScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const id = typeof params.id === "string" ? params.id : "";
  return (
    <ConnectionGuard>
      <PersonContent id={id} key={id} />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  head: {
    alignItems: "center",
    flexDirection: "row",
    gap: spacing[3],
    marginHorizontal: spacing[5],
    marginTop: spacing[2],
  },
  hint: { marginHorizontal: spacing[5], marginTop: spacing[3] },
  words: { flex: 1, gap: 2, minWidth: 0 },
});
