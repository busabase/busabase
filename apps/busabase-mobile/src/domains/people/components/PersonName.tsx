import type { UserRefVO } from "busabase-contract/types";
import type { TextPart } from "busabase-core/domains/people/people-in-text";
import { isSomebody } from "busabase-core/domains/people/person-ref";
import type { ReactNode } from "react";
import { type StyleProp, Text, type TextStyle } from "react-native";
import { usePeopleCopy } from "../hooks/use-people-copy";
import { type Identity, useOpenIdentity } from "./PeopleSheet";

interface LinkProps {
  children: ReactNode;
  style?: StyleProp<TextStyle>;
  who: Identity | null;
}

/** Words that stand for a person or an agent. Nobody behind them, and they are only words. */
export function IdentityLink({ children, style, who }: LinkProps) {
  const open = useOpenIdentity();
  const press = open && who ? () => open(who) : undefined;
  return (
    // A link, because that is what a screen reader finds inside a longer text.
    <Text accessibilityRole={press ? "link" : undefined} onPress={press} style={style}>
      {children}
    </Text>
  );
}

/** Somebody's name. */
export function PersonName({
  fallbackId,
  style,
  user,
}: {
  fallbackId?: string;
  style?: StyleProp<TextStyle>;
  user: UserRefVO | null | undefined;
}) {
  const { nameOf } = usePeopleCopy();
  return (
    <IdentityLink style={style} who={isSomebody(user) ? { person: user } : null}>
      {nameOf(user, fallbackId)}
    </IdentityLink>
  );
}

/** A sentence about people. `markPeople` put them into it. */
export function PeopleInText({ parts }: { parts: readonly TextPart[] }) {
  return parts.map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      <IdentityLink
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one sentence never move.
        key={index}
        who={isSomebody(part.person) ? { person: part.person } : null}
      >
        {part.name}
      </IdentityLink>
    ),
  );
}
