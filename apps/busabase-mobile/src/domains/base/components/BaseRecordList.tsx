import { getRecordTitle } from "busabase-core/dashboard/change-request";
import { NativeRow, NativeSection } from "~/components/native-screen";
import { getPreview } from "~/domains/review/utils/busabase-display";
import { useI18n } from "~/i18n";
import { formatListTime } from "~/lib/format";
import type { BaseDetailController } from "../hooks/use-base-detail-controller";
import { recordCountCaption } from "../utils/record-pagination";

interface Props {
  records: BaseDetailController["records"];
  /** What the Base or View really holds; `null` when the server cannot say. */
  total?: number | null;
  /** Rows only: a group's own header already carries the name and the count. */
  bare?: boolean;
  onOpenRecord: (recordId: string) => void;
}

export function BaseRecordList({ records, total, bare, onOpenRecord }: Props) {
  const { locale, t } = useI18n();
  return (
    <NativeSection
      title={bare ? undefined : t.recordView.recordsSection}
      caption={recordCountCaption(records.length, total)}
    >
      {records.map((record, index) => {
        const title = getRecordTitle(record);
        // No long text to preview → no subtitle, rather than the same
        // "nothing to preview" line under every row.
        const preview = getPreview(record.headCommit.payload, {
          definitions: record.base?.fields,
          fallback: "",
        });
        const subtitle =
          !preview || preview.trim().toLowerCase() === title.trim().toLowerCase()
            ? undefined
            : preview;
        return (
          <NativeRow
            key={record.id}
            title={title}
            subtitle={subtitle}
            meta={formatListTime(record.updatedAt, locale)}
            last={index === records.length - 1}
            onPress={() => onOpenRecord(record.id)}
          />
        );
      })}
    </NativeSection>
  );
}
