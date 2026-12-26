import type {
  BaseFieldVO,
  BaseVO,
  GalleryCardSize,
  GalleryCoverFit,
  RecordVO,
  ViewVO,
} from "busabase-contract/types";
import { ImageOff, Paperclip, RotateCcw } from "lucide-react";
import { SPALink as Link } from "openlib/ui/dashboard";
import { type ReactNode, useState } from "react";
import { useSearch } from "wouter";
import { useCoreI18n, useCoreLocale, useIString } from "../../../i18n";
import { isFileFieldType, isPeopleFieldType } from "../../base/field-types";
import { getPrimaryField } from "../../base/utils/primary-field";
import { resolveCoverField } from "../../base/utils/view-field-resolution";
import { getRecordTitle } from "../helpers/change-request";
import { pickCoverMedia } from "../helpers/cover-media";
import { getAttachmentRefs, getFieldPreviewText } from "../helpers/field";
import { mergeSearchIntoHref } from "../helpers/link-search";
import { useSourceViewSlug } from "../helpers/source-view-context";
import { withSourceView } from "../helpers/source-view-url";
import type { RecordsPagination } from "../helpers/view-types";
import type { RecordFindControl } from "../hooks/use-record-find";
import {
  RecordFindHighlightedText,
  useRecordFindHighlighter,
} from "../hooks/use-record-find-highlight";
import { CoverVideo } from "./cover-video";
import { FieldValuePreview, LookupFieldValue } from "./field-preview";
import { RecordCollectionFeedback } from "./record-collection-feedback";
import type { RecordFindOutsideScope } from "./record-find-outside-matches";
import { SkillCellValue } from "./skill-cell";

// Card min-width per size preset — column count is left to CSS `auto-fill`
// (responsive reflow), matching Airtable/Notion which don't let you drag a
// free card size.
const CARD_MIN_WIDTH: Record<GalleryCardSize, string> = {
  small: "150px",
  medium: "220px",
  large: "300px",
};

function CardField({
  field,
  showFieldLabels,
  children,
}: {
  field: BaseFieldVO;
  showFieldLabels: boolean;
  children: ReactNode;
}) {
  const resolveIString = useIString();
  return (
    <div className="min-w-0 text-xs" data-field-slug={field.slug}>
      {showFieldLabels ? (
        <div className="truncate font-medium text-muted-foreground text-xs">
          {resolveIString(field.name)}
        </div>
      ) : null}
      {children}
    </div>
  );
}

function GalleryCard({
  record,
  fields,
  relationRecords,
  coverField,
  coverFit,
  showFieldLabels,
  baseSlug,
  faded,
  onRestore,
}: {
  record: RecordVO;
  fields: BaseFieldVO[];
  relationRecords: RecordVO[];
  coverField: BaseFieldVO | null;
  coverFit: GalleryCoverFit;
  showFieldLabels: boolean;
  baseSlug: string;
  faded?: boolean;
  onRestore?: () => void;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const currentSearch = useSearch();
  const sourceViewSlug = useSourceViewSlug();
  const title = getRecordTitle(record, messages);
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null);
  const coverMedia = coverField ? pickCoverMedia(record.headCommit.payload[coverField.slug]) : null;
  const coverClassName = `h-full w-full transition-transform duration-150 ease-out motion-reduce:transition-none motion-safe:pointer-fine:group-hover:scale-105 ${coverFit === "fit" ? "object-contain" : "object-cover"}`;
  // The primary field is the card title — don't repeat it in the body.
  const primaryField = getPrimaryField(record.base);
  const primaryFieldSlug = primaryField?.slug;
  const highlightTitle = useRecordFindHighlighter(primaryField);
  const bodyFields = fields.filter(
    (field) => field.slug !== primaryFieldSlug && field.slug !== coverField?.slug,
  );

  const cover =
    coverMedia && failedCoverUrl !== coverMedia.url ? (
      coverMedia.kind === "video" ? (
        <CoverVideo
          className={coverClassName}
          fileName={coverMedia.fileName}
          onError={() => setFailedCoverUrl(coverMedia.url)}
          url={coverMedia.url}
        />
      ) : (
        <img
          alt={title}
          className={coverClassName}
          onError={() => setFailedCoverUrl(coverMedia.url)}
          src={coverMedia.url}
        />
      )
    ) : (
      // No-image fallback: keep the cover area at the same fixed aspect ratio so
      // the grid never collapses, and show the record's title initial.
      <div className="flex h-full w-full items-center justify-center bg-muted/50 text-muted-foreground">
        {coverField ? (
          <span className="font-semibold text-2xl uppercase opacity-70">
            {title.trim().charAt(0) || "?"}
          </span>
        ) : (
          <ImageOff size={22} className="opacity-40" />
        )}
      </div>
    );

  return (
    <div
      className={`group flex flex-col overflow-hidden rounded-lg border border-border/60 bg-card transition-shadow hover:shadow-md ${
        faded ? "opacity-60 hover:opacity-100" : ""
      }`}
      data-record-id={record.id}
    >
      <Link
        className="block aspect-[3/2] w-full overflow-hidden bg-muted/30"
        href={mergeSearchIntoHref(
          withSourceView(`/base/${baseSlug}/${record.id}`, sourceViewSlug),
          currentSearch,
        )}
      >
        {cover}
      </Link>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 px-3 py-2.5">
        <Link
          className="truncate font-medium text-foreground text-sm hover:underline"
          href={mergeSearchIntoHref(
            withSourceView(`/base/${baseSlug}/${record.id}`, sourceViewSlug),
            currentSearch,
          )}
          title={title}
        >
          {highlightTitle(title)}
        </Link>
        {bodyFields.map((field) => {
          const rawValue = record.headCommit.payload[field.slug];
          if (field.type === "relation" || isPeopleFieldType(field.type)) {
            return (
              <CardField field={field} showFieldLabels={showFieldLabels} key={field.id}>
                <FieldValuePreview
                  field={field}
                  fieldUsers={record.fieldUsers}
                  records={relationRecords}
                  value={rawValue}
                />
              </CardField>
            );
          }
          if (field.type === "lookup") {
            return (
              <CardField field={field} showFieldLabels={showFieldLabels} key={field.id}>
                <LookupFieldValue
                  computed={record.computedFields?.[field.slug]}
                  field={field}
                  fieldUsers={record.fieldUsers}
                  records={relationRecords}
                  value={rawValue}
                />
              </CardField>
            );
          }
          if (field.type === "skill") {
            return getAttachmentRefs(rawValue).length === 0 ? null : (
              <CardField field={field} showFieldLabels={showFieldLabels} key={field.id}>
                <SkillCellValue field={field} record={record} value={rawValue} />
              </CardField>
            );
          }
          const preview = getFieldPreviewText(field, rawValue, messages, locale);
          if (!preview || preview === "-") {
            return null;
          }
          return (
            <CardField field={field} showFieldLabels={showFieldLabels} key={field.id}>
              <div className="truncate text-muted-foreground text-xs" title={preview}>
                {isFileFieldType(field.type) ? (
                  <span className="inline-flex items-center gap-1">
                    <Paperclip size={10} className="shrink-0" />
                    {preview}
                  </span>
                ) : (
                  <RecordFindHighlightedText field={field} text={preview} />
                )}
              </div>
            </CardField>
          );
        })}
        {faded && onRestore ? (
          <button
            className="mt-1 inline-flex w-fit items-center gap-1 rounded border border-border/60 bg-card px-2 py-0.5 text-xs transition-colors hover:bg-accent"
            onClick={onRestore}
            type="button"
          >
            <RotateCcw className="size-3" />
            {messages.common.restore}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Gallery view — a responsive card wall over the same records the table view
 * shows. It only changes how records are presented; filtering/sorting still come
 * from the shared `applyViewConfigToRecords`, so the underlying data is one copy.
 */
export function BusaBaseGallery({
  activeView,
  base,
  fields,
  records,
  relationRecords = records,
  archivedRecords = [],
  showArchivedRecords = false,
  onRestoreRecord,
  pagination,
  recordFind,
  findOutside,
}: {
  activeView: ViewVO | null;
  base: BaseVO | null;
  fields: BaseFieldVO[];
  records: RecordVO[];
  /** Loaded relation targets used to render relation field titles on cards. */
  relationRecords?: RecordVO[];
  archivedRecords?: RecordVO[];
  showArchivedRecords?: boolean;
  onRestoreRecord?: (record: RecordVO) => Promise<void>;
  pagination?: RecordsPagination;
  recordFind?: RecordFindControl;
  /** Where an empty find looks again without the view. */
  findOutside?: RecordFindOutsideScope;
}) {
  const config = activeView?.config;
  const coverField = resolveCoverField(base, fields, config?.coverFieldSlug);
  const coverFit: GalleryCoverFit = config?.coverFit ?? "cover";
  const cardSize: GalleryCardSize = config?.cardSize ?? "medium";
  const showFieldLabels = config?.showFieldLabels ?? false;
  const baseSlug = base?.slug ?? records[0]?.base.slug ?? "";
  const pending = Boolean(
    pagination?.isLoading ||
      recordFind?.isPending ||
      (recordFind?.hasQuery && pagination?.isFetching),
  );
  const showArchived = showArchivedRecords && !recordFind?.hasQuery && !recordFind?.isPending;

  if (
    pending ||
    pagination?.error ||
    (records.length === 0 && !(showArchived && archivedRecords.length > 0))
  ) {
    return (
      <div aria-busy={pending} className="px-2 py-6" data-testid="base-gallery">
        <RecordCollectionFeedback
          empty={records.length === 0}
          error={recordFind?.isPending ? null : pagination?.error}
          find={recordFind}
          findOutside={findOutside}
          onRetry={pagination?.onRetry}
          pending={pending}
        />
      </div>
    );
  }

  return (
    <div
      className="grid gap-3 pb-5"
      data-testid="base-gallery"
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${CARD_MIN_WIDTH[cardSize]}, 1fr))` }}
    >
      {records.map((record) => (
        <GalleryCard
          baseSlug={baseSlug}
          coverField={coverField}
          coverFit={coverFit}
          fields={fields}
          key={record.id}
          relationRecords={relationRecords}
          record={record}
          showFieldLabels={showFieldLabels}
        />
      ))}
      {showArchived
        ? archivedRecords.map((record) => (
            <GalleryCard
              baseSlug={baseSlug}
              coverField={coverField}
              coverFit={coverFit}
              faded
              fields={fields}
              key={record.id}
              onRestore={onRestoreRecord ? () => void onRestoreRecord(record) : undefined}
              relationRecords={relationRecords}
              record={record}
              showFieldLabels={showFieldLabels}
            />
          ))
        : null}
    </div>
  );
}
