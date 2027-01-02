import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { NativeInlineError } from "~/components/native-screen";
import { Button } from "~/components/ui/Button";
import { spacing, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

interface Action {
  label: string;
  onPress: () => void;
  loading?: boolean;
}

interface Props {
  face: ReactNode;
  name: string;
  /** What there is to say about them, a line each. */
  lines: readonly (string | null | undefined | false)[];
  /** The first one is what most people are here for. */
  actions: readonly (Action | null | false)[];
  problem?: string | null;
}

/** What the card of a person and that of an agent look like. */
export function IdentityCard({ actions, face, lines, name, problem }: Props) {
  const tokens = useTokens();
  return (
    <View style={styles.card}>
      <View style={styles.head}>
        {face}
        <View style={styles.words}>
          <Text
            accessibilityRole="header"
            numberOfLines={2}
            style={[typography.h2, { color: tokens.foreground }]}
          >
            {name}
          </Text>
          {lines.map((line) =>
            line ? (
              <Text key={line} style={[typography.small, { color: tokens.mutedForeground }]}>
                {line}
              </Text>
            ) : null,
          )}
        </View>
      </View>
      {problem ? <NativeInlineError message={problem} /> : null}
      {actions
        .filter((action) => action !== null && action !== false)
        .map((action, index) => (
          <Button
            fullWidth
            key={action.label}
            variant={index === 0 ? "primary" : "secondary"}
            {...action}
          />
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing[3], paddingTop: spacing[2] },
  // As tall as what comes, so that the sheet does not jump under the finger.
  head: { flexDirection: "row", gap: spacing[3], minHeight: 64 },
  words: { flex: 1, gap: 2, minWidth: 0 },
});
