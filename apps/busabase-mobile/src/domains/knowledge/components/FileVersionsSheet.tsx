import type { FileVersionVO } from "busabase-contract/types";
import { formatMemberChipLabel } from "busabase-core/dashboard/format";
import { Download, ImagePlus, Paperclip } from "lucide-react-native";
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  NativeActionBar,
  NativeActionItem,
  NativeActionRow,
  NativeBottomSheet,
  NativeLoadingState,
} from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { fmt, useI18n } from "~/i18n";
import { resolveAttachmentUrl } from "~/lib/attachment";
import { formatBytes, formatDate } from "~/lib/format";
import { radius, spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useFileVersions } from "../hooks/use-file-versions";

interface FileVersionsSheetProps {
  nodeId: string;
  open: boolean;
  onClose: () => void;
}

/** A File node's version history: upload a new version, download or bring back an earlier one. */
export function FileVersionsSheet({ nodeId, open, onClose }: FileVersionsSheetProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const copy = t.fileNode;
  const files = useFileVersions(nodeId, open);
  const { versions, versionsQuery } = files;

  return (
    <NativeBottomSheet
      visible={open}
      title={copy.versions}
      description={copy.versionsDescription}
      showCloseButton
      maxHeight="88%"
      onClose={() => {
        if (files.busy) return;
        files.clearNotice();
        onClose();
      }}
      footer={
        files.unsupported ? undefined : (
          <NativeActionBar>
            <Text style={[typography.caption, { color: tokens.mutedForeground }]}>
              {files.uploading ? copy.uploading : copy.upload}
            </Text>
            <NativeActionRow>
              <NativeActionItem>
                <Button
                  label={copy.chooseFile}
                  fullWidth
                  loading={files.uploading}
                  disabled={files.busy}
                  leadingIcon={<Paperclip size={17} color={tokens.primaryForeground} />}
                  onPress={() => void files.uploadFile()}
                />
              </NativeActionItem>
              <NativeActionItem>
                <Button
                  label={copy.choosePhoto}
                  variant="secondary"
                  fullWidth
                  disabled={files.busy}
                  leadingIcon={<ImagePlus size={17} color={tokens.foreground} />}
                  onPress={() => void files.uploadPhoto()}
                />
              </NativeActionItem>
            </NativeActionRow>
          </NativeActionBar>
        )
      }
    >
      {files.notice ? (
        <Text
          accessibilityLiveRegion="polite"
          style={[
            typography.small,
            styles.notice,
            {
              backgroundColor: tokens.muted,
              color: files.notice.tone === "error" ? tokens.destructive : tokens.merged.text,
            },
          ]}
        >
          {files.notice.text}
        </Text>
      ) : null}
      {versionsQuery.isPending ? <NativeLoadingState label={copy.loadingVersions} /> : null}
      {versionsQuery.error ? (
        <Text style={[typography.small, { color: tokens.destructive }]}>
          {files.unsupported ? copy.versionsUnsupported : versionsQuery.error.message}
        </Text>
      ) : null}
      {versions.length > 0 ? (
        <ScrollView nestedScrollEnabled style={[styles.list, { borderColor: tokens.border }]}>
          {versions.map((version, index) => (
            <VersionRow
              // Newest first, numbered from the oldest, so a number never moves
              // once given. Not keyed by asset alone: a restore repeats one.
              key={`${version.assetId}-${versions.length - index}`}
              version={version}
              number={versions.length - index}
              last={index === versions.length - 1}
              // After a switch back, an older entry can be the very file shown now.
              isShownNow={version.assetId === versions.find((item) => item.current)?.assetId}
              disabled={files.busy}
              switching={files.switchingAssetId === version.assetId}
              onDownload={() =>
                void Linking.openURL(resolveAttachmentUrl(files.serverUrl, version.url)).catch(
                  () => undefined,
                )
              }
              onMakeCurrent={() => files.makeCurrent(version)}
            />
          ))}
        </ScrollView>
      ) : null}
      {versions.length === 1 ? (
        <Text style={[typography.small, { color: tokens.mutedForeground }]}>{copy.onlyOne}</Text>
      ) : null}
    </NativeBottomSheet>
  );
}

interface VersionRowProps {
  version: FileVersionVO;
  number: number;
  last: boolean;
  isShownNow: boolean;
  disabled: boolean;
  switching: boolean;
  onDownload: () => void;
  onMakeCurrent: () => void;
}

function VersionRow({
  version,
  number,
  last,
  isShownNow,
  disabled,
  switching,
  onDownload,
  onMakeCurrent,
}: VersionRowProps) {
  const tokens = useTokens();
  const { locale, t } = useI18n();
  const copy = t.fileNode;
  const author = version.author
    ? formatMemberChipLabel({ ...version.author, email: null, role: null }, version.author.id)
    : null;
  const details = [formatBytes(version.size), author, formatDate(version.createdAt, locale)]
    .filter(Boolean)
    .join(" · ");
  const badge = version.current ? copy.current : version.kind === "created" ? copy.original : null;

  return (
    <View
      style={[
        styles.row,
        !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: tokens.border },
      ]}
    >
      <View style={styles.rowTop}>
        <View style={styles.rowText}>
          <View style={styles.rowTitle}>
            <Text style={[typography.small, { color: tokens.mutedForeground }]}>
              {fmt(copy.versionNumber, { number })}
            </Text>
            {badge ? (
              <Text
                style={[
                  typography.caption,
                  styles.badge,
                  { backgroundColor: tokens.muted, color: tokens.foreground },
                ]}
              >
                {badge}
              </Text>
            ) : null}
          </View>
          <Text numberOfLines={2} style={[typography.bodyEm, { color: tokens.foreground }]}>
            {version.fileName}
          </Text>
          <Text style={[typography.small, { color: tokens.mutedForeground }]}>{details}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={fmt(copy.downloadVersion, { name: version.fileName })}
          style={({ pressed }) => [styles.download, { opacity: pressed ? 0.6 : 1 }]}
          onPress={onDownload}
        >
          <Download size={19} color={tokens.foreground} />
        </Pressable>
      </View>
      {isShownNow ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled, busy: switching }}
          disabled={disabled}
          style={({ pressed }) => [
            styles.makeCurrent,
            { borderColor: tokens.border, opacity: disabled ? 0.5 : pressed ? 0.7 : 1 },
          ]}
          onPress={onMakeCurrent}
        >
          {switching ? <ActivityIndicator size="small" color={tokens.primary} /> : null}
          <Text style={[typography.small, { color: tokens.foreground }]}>
            {switching ? copy.makingCurrent : copy.makeCurrent}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { borderRadius: radius.md, padding: spacing[3] },
  list: { maxHeight: 380, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md },
  row: { padding: spacing[3], gap: spacing[2] },
  rowTop: { flexDirection: "row", alignItems: "flex-start", gap: spacing[2] },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { flexDirection: "row", alignItems: "center", gap: spacing[2] },
  badge: { borderRadius: radius.md, overflow: "hidden", paddingHorizontal: 6, paddingVertical: 2 },
  download: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  makeCurrent: {
    alignSelf: "flex-start",
    minHeight: 40,
    paddingHorizontal: spacing[3],
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing[2],
  },
});
