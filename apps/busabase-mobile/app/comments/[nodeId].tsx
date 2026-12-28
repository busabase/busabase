import { useLocalSearchParams, useRouter } from "expo-router";
import { ArrowLeft } from "lucide-react-native";
import { Pressable } from "react-native";
import { CommentsSection } from "~/domains/review/components/CommentsSection";
import { ContentTasks } from "~/domains/tasks/components/ContentTasks";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { mobile } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

/** Comments on a node itself: a folder, doc, table, file, skill, app… */
function NodeCommentsContent() {
  const params = useLocalSearchParams<{ nodeId?: string; name?: string }>();
  const nodeId = typeof params.nodeId === "string" ? params.nodeId : "";
  const router = useRouter();
  const tokens = useTokens();
  const { t } = useI18n();
  return (
    <DrawerScaffold
      title={params.name || t.recordView.commentsSection}
      subtitle={params.name ? t.recordView.commentsSection : undefined}
      headerLeading={
        <Pressable
          accessibilityLabel={t.recordView.goBack}
          accessibilityRole="button"
          hitSlop={mobile.hitSlop}
          onPress={() => (router.canGoBack() ? router.back() : router.replace("/drawer/home"))}
        >
          <ArrowLeft size={22} color={tokens.foreground} />
        </Pressable>
      }
    >
      {nodeId ? (
        <>
          <ContentTasks content={{ nodeId, name: params.name }} key={`tasks:${nodeId}`} />
          <CommentsSection key={nodeId} subjectType="node" subjectId={nodeId} />
        </>
      ) : null}
    </DrawerScaffold>
  );
}

export default function NodeCommentsScreen() {
  return (
    <ConnectionGuard>
      <NodeCommentsContent />
    </ConnectionGuard>
  );
}
