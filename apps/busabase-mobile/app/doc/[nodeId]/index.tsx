import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { asNodeDetail } from "busabase-core/dashboard/node-detail";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ChevronDown, ChevronUp, FileDown, Pencil } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import { CollapsedMarkdown } from "~/components/MarkdownView";
import {
  NativeActionBar,
  NativeActionItem,
  NativeActionRow,
  NativeEmptyState,
  NativeErrorState,
  NativeInlineError,
  NativeLoadingState,
  NativeRow,
  NativeSection,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { useConnection } from "~/connection/connection-store";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { useI18n } from "~/i18n";
import { exportDocToPdf } from "~/lib/doc-pdf";
import { formatDate } from "~/lib/format";
import { typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

const COLLAPSED_BODY_LINES = 12;

function getDocBodyStats(body: string) {
  const empty = body.trim().length === 0;
  const lineCount = body.length === 0 ? 0 : body.split(/\r\n|\r|\n/).length;

  return { empty, lineCount };
}

function DocDetailContent() {
  const params = useLocalSearchParams<{ nodeId?: string }>();
  const nodeId = typeof params.nodeId === "string" ? params.nodeId : "";
  const tokens = useTokens();
  const router = useRouter();
  const { locale, t } = useI18n();
  const buda = useBusabaseOrpc();
  const { state } = useConnection();
  const serverUrl = state.status === "connected" ? state.connection.serverUrl : null;
  const [bodyExpanded, setBodyExpanded] = useState(false);

  const docQuery = useQuery(
    buda && nodeId
      ? buda.orpc.nodes.get.queryOptions({ input: { nodeId, type: "doc" } })
      : { queryKey: ["no-connection", "doc", nodeId], queryFn: skipToken },
  );
  // `nodes.get` answers for every node type, so narrow before reading `.body`.
  // A `nodeId` that is really a slug shared with another type resolves to that
  // other type's detail here; `asNodeDetail` turns that into the same
  // "Doc not found" empty state below rather than a blank body.
  const doc = asNodeDetail(docQuery.data, "doc");
  const bodyStats = doc ? getDocBodyStats(doc.body) : null;
  const isLongBody = (bodyStats?.lineCount ?? 0) > COLLAPSED_BODY_LINES;
  const exportPdf = useMutation({
    mutationFn: async () => {
      if (doc) await exportDocToPdf({ title: doc.node.name, body: doc.body, serverUrl });
    },
  });

  return (
    <DrawerScaffold
      subtitle={doc?.node.description || undefined}
      title={doc?.node.name ?? t.docNode.title}
      titleNumberOfLines={2}
      refreshing={docQuery.isRefetching}
      onRefresh={() => void docQuery.refetch()}
      footer={
        doc ? (
          <NativeActionBar>
            {exportPdf.isError ? (
              <NativeInlineError
                message={t.docNode.exportFailed}
                onReset={() => exportPdf.reset()}
              />
            ) : null}
            <NativeActionRow>
              <NativeActionItem>
                <Button
                  label={t.docNode.exportPdf}
                  variant="secondary"
                  fullWidth
                  disabled={bodyStats?.empty}
                  loading={exportPdf.isPending}
                  leadingIcon={<FileDown size={18} color={tokens.foreground} />}
                  onPress={() => exportPdf.mutate()}
                />
              </NativeActionItem>
              <NativeActionItem>
                <Button
                  label={t.common.edit}
                  variant="secondary"
                  fullWidth
                  leadingIcon={<Pencil size={18} color={tokens.foreground} />}
                  onPress={() =>
                    router.push({ pathname: "/doc/[nodeId]/edit", params: { nodeId } })
                  }
                />
              </NativeActionItem>
            </NativeActionRow>
          </NativeActionBar>
        ) : undefined
      }
    >
      {docQuery.isLoading ? <NativeLoadingState label={t.docNode.loading} /> : null}
      {docQuery.error ? (
        <NativeErrorState
          message={docQuery.error.message}
          onRetry={() => void docQuery.refetch()}
        />
      ) : null}
      {!docQuery.isLoading && !docQuery.error && !doc ? (
        <NativeEmptyState title={t.docNode.notFound} />
      ) : null}

      {doc ? (
        <NativeSection title={t.docNode.content} caption={formatDate(doc.node.updatedAt, locale)}>
          <View style={styles.bodyWrap}>
            {bodyStats?.empty ? (
              <Text style={[typography.body, styles.body, { color: tokens.mutedForeground }]}>
                {t.docNode.empty}
              </Text>
            ) : (
              <CollapsedMarkdown
                collapsed={isLongBody && !bodyExpanded}
                maxHeight={COLLAPSED_BODY_LINES * 22}
              >
                {doc.body}
              </CollapsedMarkdown>
            )}
          </View>
          {isLongBody ? (
            <NativeRow
              title={bodyExpanded ? t.recordView.showLess : t.recordView.showMore}
              leading={
                bodyExpanded ? (
                  <ChevronUp size={18} color={tokens.mutedForeground} />
                ) : (
                  <ChevronDown size={18} color={tokens.mutedForeground} />
                )
              }
              last
              onPress={() => setBodyExpanded((current) => !current)}
            />
          ) : null}
        </NativeSection>
      ) : null}
    </DrawerScaffold>
  );
}

export default function DocDetailScreen() {
  return (
    <ConnectionGuard>
      <DocDetailContent />
    </ConnectionGuard>
  );
}

const styles = StyleSheet.create({
  bodyWrap: { paddingHorizontal: 14, paddingVertical: 12 },
  body: { lineHeight: 22 },
});
