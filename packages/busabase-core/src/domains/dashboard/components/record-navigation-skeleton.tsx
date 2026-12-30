import type { BaseFieldVO, BaseVO } from "busabase-contract/types";
import { useReducedMotion } from "framer-motion";
import { useIString } from "../../../i18n";
import { getPrimaryField } from "../../base/utils/primary-field";
import { isRecordLongField } from "../helpers/field";
import { recordReadingGroups } from "../helpers/record-reading";
import { useIsAnonymousVisitor } from "../visitor-context";
import { useRecordLayout } from "./record-layout";
import { ShimmerSkeleton } from "./shimmer-skeleton";

interface Props {
  base: BaseVO;
  panelOpen: boolean;
}

// The preview stays mounted underneath so a failed request keeps its scroll, files and groups.
export function RecordNavigationSkeleton({ base, panelOpen }: Props) {
  const resolveIString = useIString();
  const { layout } = useRecordLayout();
  const { pinned, sections } = recordReadingGroups(base, layout?.config);
  const primary = getPrimaryField(base);
  const isAnon = useIsAnonymousVisitor();
  const animated = !useReducedMotion();
  const bar = (className: string) => <ShimmerSkeleton animated={animated} className={className} />;
  // Bound the number of animated blocks even on Bases with hundreds of columns.
  let rowsLeft = 48;
  const fieldRow = (field: BaseFieldVO, pin = false) => {
    const wide = !pin && isRecordLongField(field);
    const label = (
      <div className="wrap-anywhere text-muted-foreground text-xs leading-4">
        {resolveIString(field.name)}
      </div>
    );
    if (wide) {
      return (
        <div key={field.id} className="space-y-3 border-border/50 border-t py-4">
          {label}
          {bar("h-3.5 w-11/12")}
          {bar("h-3.5 w-2/3")}
        </div>
      );
    }
    const choice = field.type === "select" || field.type === "multiselect";
    const width = field.type === "number" ? "w-24" : field.type === "email" ? "w-48" : "w-32";
    return (
      <div
        key={field.id}
        className={
          pin
            ? "min-w-0 basis-50 space-y-1"
            : "grid min-w-0 items-center gap-1 border-border/50 border-t py-2.5 pr-2 @lg/record:grid-cols-[180px_minmax(0,1fr)] @lg/record:gap-x-5"
        }
      >
        {label}
        <div className={choice ? "flex h-7 items-center" : "flex h-5 items-center"}>
          {choice ? bar("h-5 w-20 max-w-full rounded-full") : bar(`h-3.5 max-w-full ${width}`)}
        </div>
      </div>
    );
  };

  return (
    <div
      aria-hidden="true"
      data-testid="record-navigation-skeleton"
      className={`absolute inset-0 z-10 grid grid-cols-1 content-start gap-6 overflow-hidden bg-background px-6 pt-2 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150 ${isAnon ? "" : "lg:grid-cols-[minmax(0,1fr)_auto]"}`}
    >
      <div className={isAnon ? "min-w-0" : "w-full min-w-0 max-w-[960px] justify-self-center"}>
        <div className="mt-2 flex flex-col gap-1">
          {primary && (
            <div className="text-muted-foreground text-xs">{resolveIString(primary.name)}</div>
          )}
          <div className="flex h-8 items-center sm:h-11">{bar("h-6 w-56 max-w-full sm:h-9")}</div>
        </div>
        <div className="@container/record mt-5">
          {pinned.length > 0 && (
            <div className="mb-4 flex max-w-218 flex-wrap gap-x-6 gap-y-4">
              {pinned.map((field) => fieldRow(field, true))}
            </div>
          )}
          {sections.map(({ title, collapsed, fields }) => {
            if (rowsLeft <= 0) return null;
            const visible = collapsed ? [] : fields.slice(0, rowsLeft);
            rowsLeft -= visible.length + (title ? 1 : 0);
            return (
              <div key={fields[0].id}>
                {title && <div className="mt-6 py-2 font-semibold">{title}</div>}
                {visible.map((field) => fieldRow(field))}
              </div>
            );
          })}
        </div>
      </div>
      {!isAnon && (
        <div className={panelOpen ? "mt-2 space-y-6 lg:w-72 xl:w-80" : "hidden lg:block lg:w-12"}>
          {panelOpen &&
            ["lineage", "audit", "history"].map((section) => (
              <div key={section} className="space-y-4 border-border/60 border-t pt-5">
                {bar("h-3 w-1/4")}
                {bar("h-3.5 w-3/4")}
                {bar("h-3.5 w-1/2")}
                {bar("h-3.5 w-2/3")}
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
