import { ChevronDown, ChevronRight } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { NativeRow, NativeSection } from "~/components/native-screen";
import { useTokens } from "~/theme/use-tokens";

/** Not what they came for, so it is only a line until they want to look. */
export function TaskFold({
  children,
  count,
  title,
}: {
  /** Rendered, and read, only once it is open. */
  children: ReactNode;
  count: number;
  title: string;
}) {
  const tokens = useTokens();
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <NativeSection>
      <NativeRow
        last={!open}
        onPress={() => setOpen(!open)}
        title={`${title} · ${count}`}
        trailing={<Chevron color={tokens.mutedForeground} size={18} />}
      />
      {open ? children : null}
    </NativeSection>
  );
}
