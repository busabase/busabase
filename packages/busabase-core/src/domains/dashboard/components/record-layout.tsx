"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { BaseVO, RecordLayoutVO } from "busabase-contract/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "kui/dropdown-menu";
import {
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  PanelsTopLeft,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useLocation, useSearch } from "wouter";
import { useCoreI18n } from "../../../i18n";
import { useDashboardVisitorKind } from "../visitor-context";
import { NodeAgentPromptsDialog } from "./node-agent-prompts-dialog";
import { RecordToolbarButton, restoreToolbarFocus } from "./record-toolbar-button";

const DEFAULT = "default";
const sessionChoices = new Map<string, string>();

const remembered = (key: string) => {
  try {
    return sessionChoices.get(key) ?? localStorage.getItem(key);
  } catch {
    return null;
  }
};

const remember = (key: string, id: string | null) => {
  try {
    if (id) localStorage.setItem(key, id);
    else localStorage.removeItem(key);
    sessionChoices.delete(key);
  } catch {
    sessionChoices.set(key, id ?? DEFAULT);
  }
};

interface GroupActions {
  expandAll: () => void;
  collapseAll: () => void;
  reset: () => void;
}

interface ReadingState {
  scrollRef?: RefObject<HTMLDivElement | null>;
  layout: RecordLayoutVO | null;
  layouts: RecordLayoutVO[];
  select?: (id: string) => void;
  pending?: boolean;
  unavailable?: boolean;
  retry?: () => void;
  groupActions?: GroupActions | null;
  setGroupActions?: (actions: GroupActions | null) => void;
}

const RecordLayoutContext = createContext<ReadingState>({ layout: null, layouts: [] });
export const useRecordLayout = () => useContext(RecordLayoutContext);

interface ProviderProps {
  children: ReactNode;
  scope: string;
  baseId?: string;
  orpc: BusabaseQueryUtils;
}

/** One resolution for the titlebar, share dialog, and reader. URL choices are visit-local. */
export function RecordLayoutProvider({ children, scope, baseId = "", orpc }: ProviderProps) {
  const visitor = useDashboardVisitorKind();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [groupActions, setGroupActions] = useState<GroupActions | null>(null);
  const [location, navigate] = useLocation();
  const search = useSearch();
  const requested = new URLSearchParams(search).get("layout")?.trim() || null;
  const key = `busabase.recordLayout.v1:${scope}:${baseId}`;
  const member = visitor === "member" && Boolean(baseId);
  const choice = member ? remembered(key) : null;
  const id = requested ?? choice ?? DEFAULT;
  const list = useQuery({
    ...orpc.bases.listRecordLayouts.queryOptions({ input: { baseId } }),
    enabled: member,
    staleTime: 60000,
    retry: 1,
  });
  const publicLayout = useQuery({
    ...orpc.bases.getRecordLayout.queryOptions({ input: { baseId, layoutId: id } }),
    enabled: visitor === "anonymous" && !!baseId && id !== DEFAULT,
    retry: 1,
  });
  const layouts = member ? (list.data ?? []) : [];
  const layout = member
    ? (layouts.find((item) => item.id === id) ?? null)
    : visitor === "anonymous"
      ? (publicLayout.data ?? null)
      : null;
  const query = member ? list : publicLayout;
  const resolving = Boolean(baseId) && visitor !== "embed" && id !== DEFAULT;

  useEffect(() => {
    if (
      member &&
      choice &&
      choice !== DEFAULT &&
      list.isSuccess &&
      !list.data.some((item) => item.id === choice)
    )
      remember(key, null);
  }, [member, choice, key, list.isSuccess, list.data]);

  const select = (next: string) => {
    remember(key, next);
    scrollRef.current?.scrollTo?.(0, 0);
    const params = new URLSearchParams(search);
    params.set("layout", next);
    navigate(`${location.split("?")[0]}?${params.toString()}`, {
      replace: true,
      state: {
        recordTransition: window.history.state?.recordTransition,
        recordSource: window.history.state?.recordSource,
      },
    });
  };

  return (
    <RecordLayoutContext.Provider
      value={{
        scrollRef,
        layout,
        layouts,
        select: member && list.data !== undefined ? select : undefined,
        groupActions,
        setGroupActions,
        pending: resolving && query.isPending,
        unavailable: resolving && !layout && query.isSuccess,
        retry: (member || resolving) && query.isError ? () => void query.refetch() : undefined,
      }}
    >
      {children}
    </RecordLayoutContext.Provider>
  );
}

const designPrompt = { key: "base-record-layout", nonce: 0 };

export function RecordLayoutDesignPrompt({
  base,
  onOpenChange,
  returnFocusTo,
}: {
  base: BaseVO;
  onOpenChange: (open: boolean) => void;
  returnFocusTo?: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <NodeAgentPromptsDialog
      nodeId={base.nodeId}
      nodeType="base"
      nodeName={base.name}
      orpc={null}
      open
      onOpenChange={onOpenChange}
      onCloseAutoFocus={(event) => restoreToolbarFocus(event, returnFocusTo?.current)}
      focusPrompt={designPrompt}
    />
  );
}

export function RecordLayoutMenuItems({ onDesign }: { onDesign: () => void }) {
  const { layout, layouts, select, groupActions } = useRecordLayout();
  const { recordView: copy } = useCoreI18n();
  if (!select) return null;

  return (
    <>
      <DropdownMenuLabel>{copy.layout}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={layout?.id ?? DEFAULT} onValueChange={select}>
        <DropdownMenuRadioItem value={DEFAULT}>{copy.layoutDefault}</DropdownMenuRadioItem>
        {layouts.map((item) => (
          <DropdownMenuRadioItem key={item.id} value={item.id}>
            <span className="min-w-0 break-words">
              {item.name}
              {item.description ? (
                <span className="block text-muted-foreground text-xs">{item.description}</span>
              ) : null}
            </span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
      {groupActions && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={groupActions.expandAll}>
            <ChevronsUpDown aria-hidden className="size-4" />
            {copy.layoutExpandAll}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={groupActions.collapseAll}>
            <ChevronsDownUp aria-hidden className="size-4" />
            {copy.layoutCollapseAll}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={groupActions.reset}>
            <RotateCcw aria-hidden className="size-4" />
            {copy.layoutResetGroups}
          </DropdownMenuItem>
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={onDesign}>
        <Sparkles aria-hidden className="size-4" />
        <span>
          {copy.layoutDesign}
          {layouts.length === 0 && (
            <span className="block text-muted-foreground text-xs">{copy.layoutDesignHint}</span>
          )}
        </span>
      </DropdownMenuItem>
    </>
  );
}

export function RecordLayoutPicker({ base, compact = false }: { base: BaseVO; compact?: boolean }) {
  const { layout, select } = useRecordLayout();
  const [design, setDesign] = useState(false);
  const compactTrigger = useRef<HTMLButtonElement>(null);
  const { recordView: copy } = useCoreI18n();
  if (!select) return null;
  const label = layout?.name ?? copy.layoutDefault;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {compact ? (
            <RecordToolbarButton
              className="hidden lg:inline-flex"
              data-testid="record-layout-picker"
              ref={compactTrigger}
              label={`${copy.layout} · ${label}`}
            >
              <PanelsTopLeft aria-hidden />
            </RecordToolbarButton>
          ) : (
            <button
              type="button"
              data-testid="record-layout-picker"
              title={label}
              aria-label={`${copy.layout} · ${label}`}
              className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-md border border-border/60 px-2 text-xs hover:bg-accent"
            >
              <PanelsTopLeft aria-hidden className="size-3.5 shrink-0" />
              <span className="hidden max-w-40 truncate sm:block">{label}</span>
              <ChevronDown aria-hidden className="size-3 shrink-0" />
            </button>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="max-h-[70dvh] w-64 max-w-[90vw] overflow-y-auto"
          onCloseAutoFocus={(event) => restoreToolbarFocus(event, compactTrigger.current)}
        >
          <RecordLayoutMenuItems onDesign={() => setDesign(true)} />
        </DropdownMenuContent>
      </DropdownMenu>
      {design ? (
        <RecordLayoutDesignPrompt
          base={base}
          onOpenChange={setDesign}
          returnFocusTo={compactTrigger}
        />
      ) : null}
    </>
  );
}
