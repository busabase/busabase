import { skipToken, useQuery } from "@tanstack/react-query";
import { asNodeDetail } from "busabase-core/dashboard/node-detail";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { FileTreeScreen } from "~/domains/knowledge/components/FileTreeScreen";
import { SkillOverview } from "~/domains/knowledge/components/SkillOverview";
import { SkillPromptBar } from "~/domains/knowledge/components/SkillPromptBar";
import { useSkillOverviewActions } from "~/domains/knowledge/hooks/use-skill-overview-actions";
import { useSkillReadme } from "~/domains/knowledge/hooks/use-skill-readme";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { NodeAgentPromptsSheet } from "~/domains/workspace/components/NodeAgentPromptsSheet";

function SkillDetailContent() {
  const params = useLocalSearchParams<{ nodeId?: string }>();
  const nodeId = typeof params.nodeId === "string" ? params.nodeId : "";
  const router = useRouter();
  const buda = useBusabaseOrpc();

  const skillQuery = useQuery(
    buda && nodeId
      ? buda.orpc.nodes.get.queryOptions({ input: { nodeId, type: "skill" } })
      : { queryKey: ["no-connection", "skill", nodeId], queryFn: skipToken },
  );
  // `nodes.get` answers for every node type; narrowing to `skill` means a slug
  // that resolved to some other type renders FileTreeScreen's not-found state
  // instead of an empty file list wearing this Skill's chrome.
  const skill = asNodeDetail(skillQuery.data, "skill");

  // The prompts name the space they run in, as the "•••" menu's sheet does.
  const authQuery = useQuery(
    buda
      ? buda.orpc.auth.verify.queryOptions()
      : { queryKey: ["no-connection", "auth"], queryFn: skipToken },
  );
  const spaceId = authQuery.data?.space.id ?? null;
  const spaceName = authQuery.data?.space.name ?? null;

  const readme = useSkillReadme(skill);
  const actions = useSkillOverviewActions({ node: skill?.node ?? null, spaceId, spaceName });
  // `undefined` = closed; `null` = open on the first prompt.
  const [promptsOpenOn, setPromptsOpenOn] = useState<string | null | undefined>(undefined);

  return (
    <>
      <FileTreeScreen
        title=""
        entityLabel="Skill"
        overview={
          readme.readme ? (
            <SkillOverview
              format={readme.readme.format}
              content={readme.content}
              loading={readme.loading}
              failed={readme.failed}
            />
          ) : null
        }
        footerPrimary={<SkillPromptBar actions={actions} onOpen={setPromptsOpenOn} />}
        onOpenAllPrompts={() => setPromptsOpenOn(null)}
        fileTree={skill}
        loading={skillQuery.isLoading}
        error={skillQuery.error ?? null}
        refreshing={skillQuery.isRefetching}
        onRefresh={() => void skillQuery.refetch()}
        onReadFile={(filePath) => {
          if (!buda) throw new Error("Not connected");
          return buda.client.fileTrees.readFile({ type: "skill", nodeId, filePath });
        }}
        onCreateChangeRequest={(input) => {
          if (!buda) throw new Error("Not connected");
          // The screen promises "the file changes only after review and merge" and then
          // navigates to the ChangeRequest, so review is not optional here.
          return buda.client.fileTrees.createChangeRequest({
            type: "skill",
            nodeId,
            autoMerge: false,
            ...input,
          });
        }}
        onChangeRequestCreated={(changeRequestId) =>
          router.push({ pathname: "/change-requests/[id]", params: { id: changeRequestId } })
        }
      />
      {skill ? (
        <NodeAgentPromptsSheet
          visible={promptsOpenOn !== undefined}
          node={skill.node}
          spaceId={spaceId}
          spaceName={spaceName}
          initialPromptKey={promptsOpenOn ?? null}
          onClose={() => setPromptsOpenOn(undefined)}
          onBack={() => setPromptsOpenOn(undefined)}
        />
      ) : null}
    </>
  );
}

export default function SkillDetailScreen() {
  return (
    <ConnectionGuard>
      <SkillDetailContent />
    </ConnectionGuard>
  );
}
