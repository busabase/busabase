import { useRouter } from "expo-router";
import {
  CircleDot,
  FileText,
  GitCommitHorizontal,
  GitPullRequest,
  ListChecks,
  ShieldCheck,
} from "lucide-react-native";
import { NativeRow } from "~/components/native-screen";
import { useI18n } from "~/i18n";
import { formatListDateTime } from "~/lib/format";
import { useTokens } from "~/theme/use-tokens";
import type { ActivityEvent, ActivityTone } from "../types/activity-events";

const toneIcons: Record<ActivityTone, typeof GitPullRequest> = {
  audit: ShieldCheck,
  change_request: GitPullRequest,
  operation: ListChecks,
  commit: GitCommitHorizontal,
  record: FileText,
};

/** One activity event, opening whatever it points at. */
export function ActivityEventRow({ event, last }: { event: ActivityEvent; last: boolean }) {
  const { locale } = useI18n();
  const router = useRouter();
  const tokens = useTokens();
  const Icon = toneIcons[event.tone] ?? CircleDot;
  const { href } = event;

  return (
    <NativeRow
      title={event.title}
      subtitle={`${event.byline} · ${formatListDateTime(event.timestamp, locale)}`}
      leading={<Icon size={18} color={tokens.mutedForeground} />}
      onPress={href ? () => router.push(href) : undefined}
      last={last}
    />
  );
}
