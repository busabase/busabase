import type { UserRefVO } from "busabase-contract/types";
import { initialsFor } from "busabase-core/dashboard/format";
import { Image, StyleSheet, Text, View } from "react-native";
import { radius, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

interface Props {
  /** What they are called where their face stands. */
  label: string;
  size: number;
  user?: Pick<UserRefVO, "image"> | null;
}

/** Somebody's face. */
export function PersonAvatar({ label, size, user }: Props) {
  const tokens = useTokens();
  const shape = { borderRadius: radius.full, height: size, width: size };
  if (user?.image) return <Image source={{ uri: user.image }} style={shape} />;
  const letters = size > 24 ? typography.h3 : typography.caption;
  return (
    <View style={[styles.letters, shape, { backgroundColor: tokens.muted }]}>
      <Text style={[letters, { color: tokens.mutedForeground }]}>{initialsFor(label)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  letters: { alignItems: "center", justifyContent: "center" },
});
