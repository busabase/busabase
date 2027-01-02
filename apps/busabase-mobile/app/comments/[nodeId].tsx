import { useLocalSearchParams } from "expo-router";
import { CommentsSection } from "~/domains/review/components/CommentsSection";
import { ContentTasks } from "~/domains/tasks/components/ContentTasks";
import { BackButton } from "~/domains/workspace/components/BackButton";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";

/** Comments on a node itself: a folder, doc, table, file, skill, app… */
function NodeCommentsContent() {
  const params = useLocalSearchParams<{ nodeId?: string; name?: string }>();
  const nodeId = typeof params.nodeId === "string" ? params.nodeId : "";
  const { t } = useI18n();
  return (
    <DrawerScaffold
      title={params.name || t.recordView.commentsSection}
      subtitle={params.name ? t.recordView.commentsSection : undefined}
      headerLeading={<BackButton otherwise="/drawer/home" />}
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
