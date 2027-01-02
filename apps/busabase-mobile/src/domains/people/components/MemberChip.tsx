import type { UserRefVO } from "busabase-contract/types";
import { formatMemberChipLabel, isFormerMember } from "busabase-core/dashboard/format";
import { isSomebody } from "busabase-core/domains/people/person-ref";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "~/i18n";
import { mobile, radius, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";
import { useOpenIdentity } from "./PeopleSheet";
import { PersonAvatar } from "./PersonAvatar";

interface Props {
  id: string;
  /** It stands in something that is pressed as a whole. */
  within: boolean;
  user?: UserRefVO;
}

/** Somebody in a cell. */
export function MemberChip({ id, user, within }: Props) {
  const tokens = useTokens();
  const { t } = useI18n();
  const open = useOpenIdentity();
  // Same label rule as the web chip (`formatMemberChipLabel`), imported rather
  // than re-implemented so the two platforms can never disagree about who a
  // given id is.
  const label = formatMemberChipLabel(user, id);
  // Someone who left the space keeps their chip, greyed out — same rule as the web chip.
  const former = isFormerMember(user);
  const spoken = former ? `${label}, ${t.recordView.formerMember}` : label;
  const look = [
    styles.chip,
    { backgroundColor: tokens.card, borderColor: tokens.border },
    former ? styles.former : null,
  ];
  const content = (
    <>
      <PersonAvatar label={label} size={20} user={user} />
      <Text
        numberOfLines={1}
        style={[typography.small, { color: former ? tokens.mutedForeground : tokens.foreground }]}
      >
        {label}
      </Text>
    </>
  );
  if (within || !open || !isSomebody(user)) {
    return (
      <View
        accessibilityLabel={former ? spoken : undefined}
        accessibilityState={former ? { disabled: true } : undefined}
        style={look}
      >
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityLabel={spoken}
      accessibilityRole="button"
      hitSlop={mobile.hitSlop}
      onPress={() => open({ person: user })}
      style={look}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    alignItems: "center",
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 6,
    paddingLeft: 3,
    paddingRight: 10,
    paddingVertical: 3,
  },
  former: { borderStyle: "dashed", opacity: 0.7 },
});
