import {
  generateSharePassword,
  isSharePasswordLengthValid,
} from "busabase-core/dashboard/share-dialog-utils";
import { getRandomValues } from "expo-crypto";
import { Check, Copy } from "lucide-react-native";
import { useState } from "react";
import { Platform, StyleSheet, Switch, Text, View } from "react-native";
import { NativeActionItem, NativeActionRow } from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { TextInput } from "~/components/ui/TextInput";
import { fmt, useI18n } from "~/i18n";
import { copyToClipboard } from "~/lib/clipboard";
import { radius, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

const MONOSPACE = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

/**
 * `generateSharePassword` draws from `globalThis.crypto.getRandomValues` by
 * default, which Hermes does not provide (and neither React Native nor Expo's
 * runtime installs it). expo-crypto's `getRandomValues` is the native CSPRNG
 * here, and the platform's own on web.
 */
const generatePassword = () => generateSharePassword((array) => getRandomValues(array));

interface NodeSharePasswordSectionProps {
  /** `nodes.share.get`: `password` is plaintext for a node manager, null for a legacy hash-only lock. */
  share: { hasPassword: boolean; password: string | null };
  /** Null when the sheet cannot build a link (no workspace id); copying the pair is hidden then. */
  publicUrl: string | null;
  busy: boolean;
  /**
   * Writes through the sheet's one `nodes.share.set` mutation, so a rejection
   * lands in the sheet's footer error like every other share write. `onSaved`
   * runs only when the write succeeded.
   */
  onSetPassword: (password: string | null, onSaved?: () => void) => void;
}

/**
 * The share sheet's password control — the mobile port of the
 * `node-share-password` block in web's `NodeShareDialog`, with the same flow
 * and wording:
 *
 *  - the switch turns protection on by GENERATING a six-digit code (nobody has
 *    to invent one) and off by clearing it;
 *  - the code is shown in plaintext, selectable, because only the node's
 *    managers can open this sheet and the server returns it to no one else —
 *    so the link and its password can be sent together at any time;
 *  - "Change" edits it in place (4–64 characters, prefilled with the current
 *    code) and only closes once the save went through;
 *  - "Copy link and password" puts both on the clipboard as two labelled lines;
 *  - a lock set before passwords were retrievable has only a hash, so it says
 *    so and offers "Change" instead of a code.
 *
 * Its edit and copy state is local on purpose: the sheet's Modal unmounts its
 * content whenever it closes, by any route, and this section unmounts when
 * sharing is switched off — either way a half-typed password is discarded.
 */
export function NodeSharePasswordSection({
  share,
  publicUrl,
  busy,
  onSetPassword,
}: NodeSharePasswordSectionProps) {
  const tokens = useTokens();
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  // The code that was last copied, so "Copied" never vouches for a code that
  // has since been regenerated or changed.
  const [copiedPassword, setCopiedPassword] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);

  const resetLocalState = () => {
    setEditing(false);
    setDraft("");
    setCopiedPassword(null);
    setCopyFailed(false);
  };

  const toggle = (next: boolean) => {
    resetLocalState();
    onSetPassword(next ? generatePassword() : null);
  };

  const startEdit = () => {
    setDraft(share.password ?? "");
    setEditing(true);
  };

  const cancelEdit = () => {
    setEditing(false);
    setDraft("");
  };

  const draftValid = isSharePasswordLengthValid(draft);
  const draftInvalid = draft.length > 0 && !draftValid;

  const save = () => {
    if (busy || !draftValid) return;
    // A rejected value stays in the box to be fixed; the error shows in the footer.
    onSetPassword(draft, resetLocalState);
  };

  const copyLinkAndPassword = async () => {
    if (!publicUrl || !share.password) return;
    const ok = await copyToClipboard(
      fmt(t.share.linkAndPasswordClipboard, { url: publicUrl, password: share.password }),
    );
    setCopiedPassword(ok ? share.password : null);
    setCopyFailed(!ok);
  };

  const copied = share.password !== null && copiedPassword === share.password;

  return (
    <View testID="node-share-password" style={styles.section}>
      <View style={styles.toggleRow}>
        <View style={styles.toggleText}>
          <Text style={[typography.bodyEm, { color: tokens.foreground }]}>
            {t.share.passwordProtectionLabel}
          </Text>
          <Text style={[typography.small, { color: tokens.mutedForeground }]}>
            {t.share.passwordProtectionHint}
          </Text>
        </View>
        <Switch
          testID="node-share-password-switch"
          accessibilityLabel={t.share.passwordProtectionLabel}
          accessibilityHint={t.share.passwordProtectionHint}
          value={share.hasPassword}
          disabled={busy}
          trackColor={{ false: tokens.muted, true: tokens.primary }}
          thumbColor={tokens.surface}
          onValueChange={toggle}
        />
      </View>

      {!share.hasPassword ? null : editing ? (
        <>
          <TextInput
            testID="node-share-password-input"
            accessibilityLabel={t.share.passwordLabel}
            accessibilityHint={t.share.passwordLengthHint}
            autoFocus
            autoComplete="off"
            textContentType="none"
            returnKeyType="done"
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={save}
            style={styles.mono}
          />
          <Text
            style={[
              typography.small,
              { color: draftInvalid ? tokens.destructive : tokens.mutedForeground },
            ]}
          >
            {t.share.passwordLengthHint}
          </Text>
          <NativeActionRow>
            <NativeActionItem>
              <Button
                testID="node-share-password-save"
                label={t.share.passwordSave}
                disabled={busy || !draftValid}
                fullWidth
                onPress={save}
              />
            </NativeActionItem>
            <NativeActionItem>
              <Button
                testID="node-share-password-cancel"
                label={t.share.passwordCancel}
                variant="ghost"
                disabled={busy}
                fullWidth
                onPress={cancelEdit}
              />
            </NativeActionItem>
          </NativeActionRow>
        </>
      ) : share.password !== null ? (
        <>
          {/* The code and its "Change" share one row; "Copy link and password"
          gets a row of its own. Side by side at half a phone's width, the
          copy label ("已复制链接和密码", "Copy link and password") wrapped. */}
          <View style={styles.valueRow}>
            <Text
              testID="node-share-password-value"
              selectable
              // Read out digit by digit, not as one large number.
              accessibilityLabel={`${t.share.passwordLabel} ${share.password.split("").join(" ")}`}
              style={[
                typography.bodyEm,
                styles.mono,
                styles.passwordValue,
                { backgroundColor: tokens.muted, color: tokens.foreground },
              ]}
            >
              {share.password}
            </Text>
            <Button
              testID="node-share-password-edit"
              label={t.share.passwordChange}
              variant="secondary"
              disabled={busy}
              onPress={startEdit}
            />
          </View>
          {publicUrl ? (
            <Button
              testID="node-share-copy-link-and-password"
              label={copied ? t.share.linkAndPasswordCopied : t.share.copyLinkAndPassword}
              leadingIcon={
                copied ? (
                  <Check size={16} color={tokens.primaryForeground} />
                ) : (
                  <Copy size={16} color={tokens.primaryForeground} />
                )
              }
              fullWidth
              onPress={() => void copyLinkAndPassword()}
            />
          ) : null}
          {copyFailed ? (
            <Text style={[typography.small, { color: tokens.destructive }]}>
              {t.share.copyLinkAndPasswordUnavailable}
            </Text>
          ) : null}
        </>
      ) : (
        <>
          <Text
            testID="node-share-password-legacy"
            style={[typography.small, { color: tokens.mutedForeground }]}
          >
            {t.share.passwordLegacy}
          </Text>
          <Button
            testID="node-share-password-edit"
            label={t.share.passwordChange}
            variant="secondary"
            disabled={busy}
            fullWidth
            onPress={startEdit}
          />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  toggleText: { flex: 1, minWidth: 0, gap: 2 },
  mono: { fontFamily: MONOSPACE },
  valueRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  passwordValue: {
    flexShrink: 1,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    paddingVertical: 8,
    letterSpacing: 2,
  },
});
