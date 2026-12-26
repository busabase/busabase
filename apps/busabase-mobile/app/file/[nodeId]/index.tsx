import { skipToken, useQuery } from "@tanstack/react-query";
import { asNodeDetail } from "busabase-core/dashboard/node-detail";
import { useLocalSearchParams } from "expo-router";
import { FileText, History } from "lucide-react-native";
import { useState } from "react";
import { Image, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useBusabaseOrpc } from "~/api/use-busabase-orpc";
import {
  NativeActionBar,
  NativeEmptyState,
  NativeErrorState,
  NativeLoadingState,
  NativeSection,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { useConnection } from "~/connection/connection-store";
import { useAttachmentKindLabel } from "~/domains/base/hooks/use-attachment-kind-label";
import { FileVersionsSheet } from "~/domains/knowledge/components/FileVersionsSheet";
import { ConnectionGuard } from "~/domains/workspace/components/ConnectionGuard";
import { DrawerScaffold } from "~/domains/workspace/components/DrawerScaffold";
import { fmt, useI18n } from "~/i18n";
import { isImageRef, resolveAttachmentUrl } from "~/lib/attachment";
import { formatBytes } from "~/lib/format";
import { typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

function FileNodeContent() {
  const params = useLocalSearchParams<{ nodeId?: string }>();
  const nodeId = typeof params.nodeId === "string" ? params.nodeId : "";
  const buda = useBusabaseOrpc();
  const tokens = useTokens();
  const { t } = useI18n();
  const kindLabel = useAttachmentKindLabel();
  const [versionsOpen, setVersionsOpen] = useState(false);
  const { state } = useConnection();
  const serverUrl = state.status === "connected" ? state.connection.serverUrl : null;
  const fileQuery = useQuery(
    buda && nodeId
      ? buda.orpc.nodes.get.queryOptions({ input: { nodeId, type: "file" } })
      : { queryKey: ["no-connection", "file", nodeId], queryFn: skipToken },
  );
  // `nodes.get` answers for every node type, so narrow before reading `.asset`.
  const file = asNodeDetail(fileQuery.data, "file");
  const asset = file?.asset;
  const notFound = !fileQuery.isLoading && !fileQuery.error && !file;
  const assetUrl = asset ? resolveAttachmentUrl(serverUrl, asset.url) : "";

  return (
    <DrawerScaffold
      title={file?.node.name ?? t.fileNode.title}
      titleNumberOfLines={2}
      subtitle={asset ? `${kindLabel(asset)} · ${formatBytes(asset.size)}` : undefined}
      refreshing={fileQuery.isRefetching}
      onRefresh={() => void fileQuery.refetch()}
      footer={
        file ? (
          <NativeActionBar>
            <Button
              label={t.fileNode.versions}
              variant="secondary"
              fullWidth
              leadingIcon={<History size={18} color={tokens.foreground} />}
              onPress={() => setVersionsOpen(true)}
            />
          </NativeActionBar>
        ) : undefined
      }
    >
      {fileQuery.isLoading ? <NativeLoadingState label={t.fileNode.loading} /> : null}
      {fileQuery.error ? (
        <NativeErrorState
          message={fileQuery.error.message}
          onRetry={() => void fileQuery.refetch()}
        />
      ) : null}
      {notFound ? (
        <NativeEmptyState title={t.fileNode.notFoundTitle} description={t.fileNode.notFoundBody} />
      ) : null}
      {asset ? (
        <NativeSection title={t.fileNode.preview} caption={asset.fileName}>
          <View
            style={[
              styles.preview,
              isImageRef(asset) ? styles.imagePreview : styles.filePreview,
              { backgroundColor: tokens.muted },
            ]}
          >
            {isImageRef(asset) ? (
              <Image source={{ uri: assetUrl }} resizeMode="contain" style={styles.previewImage} />
            ) : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={fmt(t.fileNode.openFile, { name: asset.fileName })}
                style={styles.previewFile}
                onPress={() => void Linking.openURL(assetUrl).catch(() => undefined)}
              >
                <FileText size={36} color={tokens.mutedForeground} />
                <Text style={[typography.small, { color: tokens.primary }]}>{t.fileNode.open}</Text>
              </Pressable>
            )}
          </View>
        </NativeSection>
      ) : null}
      {file ? (
        <FileVersionsSheet
          nodeId={file.node.id}
          open={versionsOpen}
          onClose={() => setVersionsOpen(false)}
        />
      ) : null}
    </DrawerScaffold>
  );
}

const styles = StyleSheet.create({
  preview: {
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  imagePreview: { height: 220 },
  filePreview: { minHeight: 112 },
  previewImage: { width: "100%", height: "100%" },
  previewFile: { alignItems: "center", gap: 8 },
});

export default function FileNodeScreen() {
  return (
    <ConnectionGuard>
      <FileNodeContent />
    </ConnectionGuard>
  );
}
