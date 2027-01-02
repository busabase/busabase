"use client";

import {
  addEdge,
  Background,
  BackgroundVariant,
  Controls,
  type Edge,
  type EdgeChange,
  Handle,
  type Node,
  type NodeChange,
  type NodeProps,
  Position,
  ReactFlow,
  type ReactFlowProps,
  ReactFlowProvider,
  useEdgesState,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useQuery } from "@tanstack/react-query";
import type { ApiKeyPermissionLevel } from "busabase-contract/access-control/api-key-level";
import { hasApiKeyLevel } from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import {
  type WorkflowAgentStepFields,
  WorkflowAgentStepFieldsSchema,
  type WorkflowDocument,
  type WorkflowEdge,
  type WorkflowHttpMethod,
  type WorkflowNode,
  type WorkflowSchedule,
  WorkflowScheduleSchema,
  type WorkflowSettings,
  type WorkflowWebhookHeader,
} from "busabase-contract/domains/rich-node/types";
import {
  isWorkflowRecordEvent,
  parseWorkflowApprovers,
  WORKFLOW_FIND_RECORDS_ACTION,
  WORKFLOW_SCHEDULE_EVENT,
  WORKFLOW_WEBHOOK_EVENT,
} from "busabase-contract/domains/workflow/run";
import type { NodeVO } from "busabase-contract/types";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "kui/alert-dialog";
import { Button } from "kui/button";
import { DropdownMenuItem } from "kui/dropdown-menu";
import { Input } from "kui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "kui/tabs";
import { Textarea } from "kui/textarea";
import {
  Bot,
  Braces,
  CircleDot,
  CircleStop,
  Clock3,
  GitBranch,
  Info,
  Play,
  Plus,
  Trash2,
  UserCheck,
  Webhook,
  Zap,
} from "lucide-react";
import {
  type CSSProperties,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type CoreI18nMessages, fmt, useCoreI18n } from "../../../i18n";
import { getGraphAriaLabels } from "../../../i18n/graph-aria";
import {
  FullscreenPreviewSurface,
  PREVIEW_DETAIL_TAB_LIST_CLASS,
  PREVIEW_DETAIL_TAB_TRIGGER_CLASS,
  PreviewFullscreenButton,
  type PreviewFullscreenState,
  usePreviewFullscreen,
} from "../../dashboard/components/preview-fullscreen";
import { NodeDetailSkeleton } from "../../dashboard/components/skeletons";
import { useWorkspacePermissionLevel } from "../../dashboard/components/split-submit-button";
import { asNodeDetail } from "../../dashboard/helpers/node-detail";
import { useReportLoadedNode } from "../../dashboard/hooks/use-report-loaded-node";
import type { NodeDetailProps } from "../../dashboard/node-detail-registry";
import type { SidePanelTabProps } from "../../dashboard/side-panel-registry";
import { useIsAnonymousVisitor } from "../../dashboard/visitor-context";
import {
  WorkflowActionSettings,
  WorkflowStepReference,
  workflowActionLabel,
} from "../../workflow/components/workflow-action-settings";
import { WorkflowAgentStepSettings } from "../../workflow/components/workflow-agent-step-settings";
import { WorkflowApproverPicker } from "../../workflow/components/workflow-approver-picker";
import { WorkflowFunctionRunIn } from "../../workflow/components/workflow-function-run-in";
import { WorkflowHookUrl } from "../../workflow/components/workflow-hook-url";
import {
  useWorkflowRunStepState,
  WorkflowRunHighlightContext,
} from "../../workflow/components/workflow-run-highlight";
import { WorkflowRunsPanel } from "../../workflow/components/workflow-runs-panel";
import { WorkflowScheduleSettings } from "../../workflow/components/workflow-schedule-settings";
import { WorkflowSecretNames } from "../../workflow/components/workflow-secret-names";
import {
  WorkflowCodeField,
  WorkflowRequestFields,
} from "../../workflow/components/workflow-step-fields";
import { WorkflowTriggerBasePicker } from "../../workflow/components/workflow-trigger-base-picker";
import { WorkflowTriggerFieldFilter } from "../../workflow/components/workflow-trigger-field-filter";
import { WorkflowWebhookHeaders } from "../../workflow/components/workflow-webhook-headers";
import { WorkflowWebhookSigning } from "../../workflow/components/workflow-webhook-signing";
import {
  getNewWorkflowNodePosition,
  getWorkflowNodeViewport,
} from "../../workflow/utils/canvas-viewport";
import { newWorkflowHookToken } from "../../workflow/utils/hook";
import type { WorkflowRunStepState } from "../../workflow/utils/run-view";
import { parseWorkflowRunLink } from "../../workflow/utils/run-view";
import { localTimeZone } from "../../workflow/utils/schedule";
import { agentNamesBySlug, workflowAgentName } from "../../workflow/utils/schedule-view";
import { useRichNodeNavigationGuard } from "../hooks/use-rich-node-navigation-guard";
import {
  RichNodeNotFound,
  RichNodeShell,
  useNodeContentSave,
  useServerDocumentSync,
} from "./rich-node-shell";

type WorkflowNodeKind = WorkflowNode["kind"];
interface WorkflowNodeFields {
  kind: WorkflowNodeKind;
  label: string;
  description: string;
  eventName: string;
  /** Trigger only: limits a record event to one Base. `""` means any Base. */
  baseId: string;
  /** Record trigger only: the watched field and the value it must change to. */
  fieldSlug: string;
  toValue: string;
  /** Schedule trigger only. `null` until the author touches it. */
  schedule: WorkflowSchedule | null;
  /** Webhook trigger only: the secret part of its URL. */
  hookToken: string;
  method: WorkflowHttpMethod;
  url: string;
  headers: WorkflowWebhookHeader[];
  /** Webhook step: signs its requests when not empty (`X-Busabase-Signature`). */
  signingSecret: string;
  webhookRuleId: string;
  functionName: string;
  /** Function step: code written in the step, run instead of a saved rule. */
  code: string;
  /** Function step: where the code runs, and for a sandbox its language and packages. */
  runIn: "server" | "sandbox";
  language: "javascript" | "python";
  packages: string;
  /** Function step: Vault items its code reads as `secrets.NAME`. Names only. */
  secrets: string[];
  /** Agent step: who is asked what, and how a run waits for the answer. */
  agent: WorkflowAgentStepFields;
  expression: string;
  duration: number;
  unit: "minutes" | "hours" | "days";
  approver: string;
  allowAgents: boolean;
  actionName: string;
  /** For record-writing actions. Kept as an object; the editor owns the JSON text. */
  fields: Record<string, unknown>;
  targetRecordId: string;
  /** Find records only: the View to read, how many, and once per record. */
  viewId: string;
  limit: number | null;
  forEach: boolean;
  outcome: string;
}
type WorkflowNodeData = WorkflowNodeFields & Record<string, unknown>;
type WorkflowNodePatch = Partial<WorkflowNodeFields>;
type WorkflowFlowNode = Node<WorkflowNodeData, "workflowStep">;

/**
 * An example to start from: read the run's data, call a URL, return what later
 * steps use. Python is for a step that runs in a sandbox.
 */
const CODE_EXAMPLES = {
  javascript: `const text = input.payload.request?.body?.text ?? "";
const res = await fetch("https://example.com/api", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ text }),
});
return { ok: res.ok, reply: await res.text() };`,
  python: `import json, urllib.request

text = input["payload"].get("request", {}).get("body", {}).get("text", "")
req = urllib.request.Request(
    "https://example.com/api",
    data=json.dumps({"text": text}).encode(),
    headers={"content-type": "application/json"},
)
with urllib.request.urlopen(req) as res:
    return {"status": res.status, "reply": res.read().decode()}`,
};

const workflowIcon = {
  trigger: CircleDot,
  webhook: Webhook,
  function: Braces,
  agent: Bot,
  condition: GitBranch,
  wait: Clock3,
  approval: UserCheck,
  action: Zap,
  end: CircleStop,
};

const WORKFLOW_NODE_KINDS: WorkflowNodeKind[] = [
  "trigger",
  "webhook",
  "function",
  "agent",
  "condition",
  "wait",
  "approval",
  "action",
  "end",
];

const triggerEventLabel = (eventName: string, messages: CoreI18nMessages): string =>
  !eventName || eventName === "manual"
    ? messages.richNodes.manual
    : eventName === "record.created"
      ? messages.richNodes.eventRecordCreated
      : eventName === "record.updated"
        ? messages.richNodes.eventRecordUpdated
        : eventName === WORKFLOW_SCHEDULE_EVENT
          ? messages.richNodes.eventSchedule
          : eventName === WORKFLOW_WEBHOOK_EVENT
            ? messages.richNodes.eventWebhook
            : eventName;

const workflowNodeSummary = (data: WorkflowNodeData, messages: CoreI18nMessages): string => {
  switch (data.kind) {
    case "trigger":
      return triggerEventLabel(data.eventName, messages);
    case "webhook":
      return `${data.method} ${data.url || messages.richNodes.webhook}`;
    case "function":
      if (data.code.trim() && data.runIn === "sandbox") return messages.richNodes.sandboxCode;
      return data.code.trim()
        ? messages.richNodes.inlineCode
        : data.functionName || data.webhookRuleId || messages.richNodes.function;
    case "agent":
      return data.agent.agentSlug || messages.richNodes.agent;
    case "condition":
      return data.expression || data.description || messages.richNodes.condition;
    case "wait":
      return `${data.duration} ${messages.richNodes[data.unit]}`;
    case "approval":
      return data.approver || messages.richNodes.approval;
    case "action":
      if (data.actionName === WORKFLOW_FIND_RECORDS_ACTION && data.forEach) {
        return messages.richNodes.actionFindRecordsEach;
      }
      return (
        workflowActionLabel(data.actionName, messages) ||
        data.description ||
        messages.richNodes.action
      );
    case "end":
      return data.outcome && data.outcome !== "completed"
        ? data.outcome
        : messages.richNodes.completed;
  }
};

// Run highlight frames win over the plain selection frame so a failed or
// paused step stays visible while it is selected.
const RUN_STATE_FRAME: Record<WorkflowRunStepState, string> = {
  done: "border-primary/60 ring-2 ring-primary/25",
  paused: "border-dashed border-primary ring-2 ring-primary/40",
  waiting_approval: "border-dashed border-primary ring-2 ring-primary/40",
  failed: "border-destructive ring-2 ring-destructive/30",
};

const RUN_STATE_CHIP: Record<WorkflowRunStepState, string> = {
  done: "bg-primary/10 text-primary",
  paused: "bg-muted text-foreground",
  waiting_approval: "bg-muted text-foreground",
  failed: "bg-destructive/10 text-destructive",
};

const runStateLabel = (state: WorkflowRunStepState, messages: CoreI18nMessages) =>
  state === "done"
    ? messages.workflowRuns.stepDone
    : state === "paused"
      ? messages.workflowRuns.stepPaused
      : state === "waiting_approval"
        ? messages.workflowRuns.statusWaitingApproval
        : messages.workflowRuns.stepFailed;

const WorkflowMemberNamesContext = createContext<Record<string, string>>({});
/** The names of the agents the steps ask, by slug. */
const WorkflowAgentNamesContext = createContext<Record<string, string>>({});

function WorkflowStepNode({ data, id, selected }: NodeProps<WorkflowFlowNode>) {
  const messages = useCoreI18n();
  const runState = useWorkflowRunStepState(id);
  const memberNames = useContext(WorkflowMemberNamesContext);
  const agentNames = useContext(WorkflowAgentNamesContext);
  const Icon = workflowIcon[data.kind];
  const summary = workflowNodeSummary(data, messages);
  const displaySummary =
    data.kind === "approval"
      ? summary
          .split(/([\s,;]+)/)
          .map((token) =>
            parseWorkflowApprovers(token).length
              ? memberNames[token.toLowerCase()] || token
              : token,
          )
          .join("")
      : data.kind === "agent"
        ? workflowAgentName(data.agent.agentSlug, agentNames, messages.richNodes.agent)
        : summary;
  return (
    <div className="flex w-max items-center" data-run-state={runState ?? undefined}>
      <div
        className={`relative w-56 border bg-card shadow-sm ${
          runState
            ? `${RUN_STATE_FRAME[runState]}${selected ? " shadow-md" : ""}`
            : selected
              ? "border-primary ring-2 ring-primary/15"
              : "border-border"
        }`}
      >
        <Handle
          className="!size-2.5 !border-background !bg-muted-foreground"
          position={Position.Left}
          type="target"
        />
        <div className="flex h-10 items-center gap-2 border-border/60 border-b px-3">
          <Icon className="size-3.5 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 truncate font-medium text-card-foreground text-xs">
            {data.label}
          </span>
          <span className="text-[10px] text-muted-foreground">{messages.richNodes[data.kind]}</span>
        </div>
        <div className="flex min-h-9 items-center gap-2 px-3 py-2 text-muted-foreground text-xs">
          <span className="min-w-0 flex-1 truncate" title={displaySummary}>
            {displaySummary}
          </span>
          {runState ? (
            <span
              className={`shrink-0 px-1.5 py-0.5 font-medium text-[10px] leading-none ${RUN_STATE_CHIP[runState]}`}
            >
              {runStateLabel(runState, messages)}
            </span>
          ) : null}
        </div>
        <Handle
          className="!size-2.5 !border-background !bg-primary"
          position={Position.Right}
          type="source"
        />
      </div>
    </div>
  );
}

const nodeTypes = { workflowStep: WorkflowStepNode };

const EMPTY_RUN_HIGHLIGHT: ReadonlyMap<string, WorkflowRunStepState> = new Map();

type WorkflowCanvasCallbacks = Pick<
  ReactFlowProps<WorkflowFlowNode, Edge>,
  "onConnect" | "onEdgeClick" | "onEdgesChange" | "onNodeClick" | "onNodesChange" | "onPaneClick"
>;

function WorkflowCanvas({
  edges,
  nodes,
  readOnly,
  onDeleteSelection,
  ...callbacks
}: WorkflowCanvasCallbacks & {
  edges: Edge[];
  nodes: WorkflowFlowNode[];
  readOnly: boolean;
  onDeleteSelection?: () => void;
}) {
  const messages = useCoreI18n();
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Delegates keyboard shortcuts from focusable React Flow nodes, not an interactive wrapper.
    <div
      className="h-full min-h-0 bg-muted/20"
      data-read-only={readOnly ? "true" : "false"}
      data-workflow-canvas=""
      onKeyDown={(event) => {
        if (
          readOnly ||
          event.defaultPrevented ||
          event.repeat ||
          event.metaKey ||
          event.ctrlKey ||
          event.altKey ||
          event.shiftKey ||
          (event.key !== "Delete" && event.key !== "Backspace")
        )
          return;
        const target = event.target;
        if (
          target instanceof HTMLElement &&
          (target.isContentEditable ||
            target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']"))
        )
          return;
        event.preventDefault();
        onDeleteSelection?.();
      }}
    >
      <ReactFlow
        ariaLabelConfig={getGraphAriaLabels(messages)}
        colorMode="system"
        connectOnClick={!readOnly}
        deleteKeyCode={null}
        edges={edges}
        edgesReconnectable={!readOnly}
        elementsSelectable
        multiSelectionKeyCode={null}
        fitView
        maxZoom={1.8}
        minZoom={readOnly ? 0.4 : 0.2}
        nodesConnectable={!readOnly}
        nodesDraggable={!readOnly}
        nodeTypes={nodeTypes}
        nodes={nodes}
        proOptions={{ hideAttribution: true }}
        {...callbacks}
      >
        <Background gap={20} size={1} variant={BackgroundVariant.Dots} />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}

const newId = (prefix: string) =>
  `${prefix}-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Date.now()}`;

const toWorkflowEdges = (edges: WorkflowEdge[]): Edge[] =>
  edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    type: "smoothstep",
    animated: false,
    label: edge.label || undefined,
    data: { outcome: edge.outcome },
  }));

const persistedWorkflowEdges = (edges: Edge[]): WorkflowEdge[] =>
  edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    label: typeof edge.label === "string" ? edge.label : "",
    outcome:
      typeof edge.data?.outcome === "string" && edge.data.outcome ? edge.data.outcome : "default",
  }));

const workflowNodeData = (node: WorkflowNode): WorkflowNodeData => ({
  kind: node.kind,
  label: node.label,
  description: node.description,
  eventName: node.kind === "trigger" ? node.eventName : "",
  // Graphs saved before Base filters existed carry no `baseId`.
  baseId: node.kind === "trigger" || node.kind === "action" ? (node.baseId ?? "") : "",
  // Graphs saved before field filters, schedules, and headers carry none.
  fieldSlug: node.kind === "trigger" ? (node.fieldSlug ?? "") : "",
  toValue: node.kind === "trigger" ? (node.toValue ?? "") : "",
  schedule: node.kind === "trigger" ? (node.schedule ?? null) : null,
  hookToken: node.kind === "trigger" ? (node.hookToken ?? "") : "",
  method: node.kind === "webhook" ? node.method : "POST",
  url: node.kind === "webhook" ? node.url : "",
  headers: node.kind === "webhook" ? (node.headers ?? []) : [],
  signingSecret: node.kind === "webhook" ? (node.signingSecret ?? "") : "",
  webhookRuleId: node.kind === "function" ? node.webhookRuleId : "",
  functionName: node.kind === "function" ? node.functionName : "",
  code: node.kind === "function" ? (node.code ?? "") : "",
  runIn: node.kind === "function" ? (node.runIn ?? "server") : "server",
  language: node.kind === "function" ? (node.language ?? "javascript") : "javascript",
  packages: node.kind === "function" ? (node.packages ?? "") : "",
  secrets: node.kind === "function" ? (node.secrets ?? []) : [],
  // Parsing keeps only the step's own fields; any other kind starts from the defaults.
  agent: WorkflowAgentStepFieldsSchema.parse(node.kind === "agent" ? node : {}),
  expression: node.kind === "condition" ? node.expression : "",
  duration: node.kind === "wait" ? node.duration : 1,
  unit: node.kind === "wait" ? node.unit : "hours",
  approver: node.kind === "approval" ? node.approver : "",
  allowAgents: node.kind === "approval" ? (node.allowAgents ?? false) : false,
  actionName: node.kind === "action" ? node.actionName : "",
  // Graphs saved before record-writing actions carry neither.
  fields: node.kind === "action" ? (node.fields ?? {}) : {},
  targetRecordId: node.kind === "action" ? (node.targetRecordId ?? "") : "",
  viewId: node.kind === "action" ? (node.viewId ?? "") : "",
  limit: node.kind === "action" ? (node.limit ?? null) : null,
  forEach: node.kind === "action" ? (node.forEach ?? false) : false,
  outcome: node.kind === "end" ? node.outcome : "completed",
});

const persistedWorkflowNode = (
  entry: WorkflowFlowNode,
  messages: CoreI18nMessages,
): WorkflowNode => {
  const data = entry.data;
  const base = {
    id: entry.id,
    position: entry.position,
    label: data.label.trim() || messages.richNodes.untitledStep,
    description: data.description,
  };
  switch (data.kind) {
    case "trigger":
      return {
        ...base,
        kind: data.kind,
        eventName: data.eventName,
        baseId: data.baseId,
        ...(isWorkflowRecordEvent(data.eventName) && data.fieldSlug
          ? { fieldSlug: data.fieldSlug, ...(data.toValue ? { toValue: data.toValue } : {}) }
          : {}),
        ...(data.eventName === WORKFLOW_SCHEDULE_EVENT
          ? { schedule: data.schedule ?? WorkflowScheduleSchema.parse({}) }
          : {}),
        ...(data.eventName === WORKFLOW_WEBHOOK_EVENT && data.hookToken
          ? { hookToken: data.hookToken }
          : {}),
      };
    case "webhook":
      return {
        ...base,
        kind: data.kind,
        method: data.method,
        url: data.url,
        // A row left empty in the editor is not a header.
        headers: data.headers.filter((header) => header.name.trim() || header.value.trim()),
        ...(data.signingSecret ? { signingSecret: data.signingSecret } : {}),
      };
    case "function":
      return {
        ...base,
        kind: data.kind,
        webhookRuleId: data.webhookRuleId,
        functionName: data.functionName,
        ...(data.code.trim() ? { code: data.code } : {}),
        ...(data.runIn === "sandbox"
          ? {
              runIn: "sandbox" as const,
              language: data.language,
              ...(data.packages.trim() ? { packages: data.packages.trim() } : {}),
            }
          : {}),
        ...(data.secrets.length ? { secrets: data.secrets } : {}),
      };
    case "agent":
      return { ...base, kind: data.kind, ...data.agent };
    case "condition":
      return { ...base, kind: data.kind, expression: data.expression };
    case "wait":
      return { ...base, kind: data.kind, duration: data.duration, unit: data.unit };
    case "approval":
      return {
        ...base,
        kind: data.kind,
        approver: data.approver,
        allowAgents: data.allowAgents,
      };
    case "action":
      return {
        ...base,
        kind: data.kind,
        actionName: data.actionName,
        fields: data.fields,
        targetRecordId: data.targetRecordId,
        baseId: data.baseId,
        ...(data.actionName === WORKFLOW_FIND_RECORDS_ACTION
          ? {
              ...(data.viewId ? { viewId: data.viewId } : {}),
              ...(data.limit ? { limit: data.limit } : {}),
              ...(data.forEach ? { forEach: true } : {}),
            }
          : {}),
      };
    case "end":
      return { ...base, kind: data.kind, outcome: data.outcome };
  }
};

interface GraphEditorProps {
  document: WorkflowDocument;
  node: NodeVO;
  orpc: BusabaseQueryUtils;
  viewerPermissionLevel?: ApiKeyPermissionLevel;
}

function GraphEditor({
  document: workflowDocument,
  node,
  orpc,
  viewerPermissionLevel,
}: GraphEditorProps) {
  const messages = useCoreI18n();
  const isAnonymous = useIsAnonymousVisitor();
  const permissionLevel = useWorkspacePermissionLevel();
  const readOnly =
    isAnonymous || !hasApiKeyLevel(viewerPermissionLevel ?? permissionLevel, "changeRequest");
  const membersQuery = useQuery({ ...orpc.spaces.members.queryOptions(), enabled: !isAnonymous });
  const memberNames = Object.fromEntries(
    (membersQuery.data ?? []).flatMap((member) =>
      member.email && member.name ? [[member.email.toLowerCase(), member.name]] : [],
    ),
  );
  const asksAnAgent = workflowDocument.nodes.some((entry) => entry.kind === "agent");
  const agentsQuery = useQuery({
    ...orpc.agents.catalog.queryOptions(),
    enabled: !isAnonymous && asksAnAgent,
  });
  const agentNames = useMemo(() => agentNamesBySlug(agentsQuery.data ?? []), [agentsQuery.data]);
  const fullscreenState = usePreviewFullscreen({ syncWithUrl: true });
  const initialNodes = useMemo<WorkflowFlowNode[]>(
    () =>
      workflowDocument.nodes.map((workflowNode, index) => ({
        id: workflowNode.id,
        type: "workflowStep" as const,
        selected: index === 0,
        position: workflowNode.position,
        data: workflowNodeData(workflowNode),
      })),
    [workflowDocument.nodes],
  );
  const initialEdges = useMemo(
    () => toWorkflowEdges(workflowDocument.edges),
    [workflowDocument.edges],
  );
  const [nodes, setNodes, applyNodeChanges] = useNodesState<WorkflowFlowNode>(initialNodes);
  const [edges, setEdges, applyEdgeChanges] = useEdgesState(initialEdges);
  const [selectedId, setSelectedId] = useState<string | null>(nodes[0]?.id ?? null);
  const [pendingNavigation, setPendingNavigation] = useState<(() => void) | null>(null);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [pendingRevealId, setPendingRevealId] = useState<string | null>(null);
  const nodesInitialized = useNodesInitialized();
  const { getNode, getViewport, setViewport } = useReactFlow<WorkflowFlowNode, Edge>();

  // Wait for React Flow's measurement, not a timer: a just-inserted node has no
  // dimensions yet. Only local additions move the camera; edits and server
  // refreshes must leave the author's viewport alone.
  useEffect(() => {
    if (!pendingRevealId || !nodesInitialized) return;
    const added = getNode(pendingRevealId);
    const canvas = canvasRef.current;
    if (!added?.measured?.width || !added.measured.height || !canvas) return;
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    const viewport = getWorkflowNodeViewport(
      { ...added.position, width: added.measured.width, height: added.measured.height },
      getViewport(),
      { width: canvas.clientWidth, height: canvas.clientHeight },
    );
    if (viewport) {
      void setViewport(viewport, {
        duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 250,
      });
    }
    setPendingRevealId(null);
  }, [getNode, getViewport, nodesInitialized, pendingRevealId, setViewport]);
  const [workflowSettings, setWorkflowSettings] = useState<WorkflowSettings>(
    workflowDocument.settings,
  );
  const [asideTab, setAsideTab] = useState<"configure" | "runs">("configure");
  const resetRunSelection = useRef<(() => void) | null>(null);
  const [invalidFields, setInvalidFields] = useState(false);
  const [asideWidth, setAsideWidth] = useState(272);
  const [asideMaxWidth, setAsideMaxWidth] = useState(800);
  const layoutRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const layout = layoutRef.current;
    if (!layout || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const max = Math.max(200, Math.min(800, entry.contentRect.width - 200));
      setAsideMaxWidth(max);
      setAsideWidth((width) => Math.min(width, max));
    });
    observer.observe(layout);
    return () => observer.disconnect();
  }, []);
  // A notification about a run links here with a fragment: open on the Runs tab.
  useEffect(() => {
    const follow = () => {
      if (parseWorkflowRunLink(window.location.hash).openRuns) setAsideTab("runs");
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  // Step states of the run picked in the Runs panel. Kept out of React Flow
  // node data on purpose: node data is what gets saved as `graph.json`.
  const [runHighlight, setRunHighlight] = useState<ReadonlyMap<
    string,
    WorkflowRunStepState
  > | null>(null);
  // Runs execute the saved graph, so name their steps from it too.
  const savedSteps = useMemo(
    () =>
      workflowDocument.nodes.map((entry) => ({
        id: entry.id,
        label: entry.label,
        ...(entry.kind === "agent"
          ? {
              agentSlug: entry.agentSlug,
              agentName: workflowAgentName(entry.agentSlug, agentNames, messages.richNodes.agent),
            }
          : {}),
      })),
    [workflowDocument.nodes, agentNames, messages],
  );
  const { error, markDirty, reviewRequestId, save, status } = useNodeContentSave(
    orpc,
    node,
    "workflow",
  );
  const hasUnsavedEdits = invalidFields || status === "dirty" || status === "error";
  const visibleStatus = invalidFields && status === "saved" ? "dirty" : status;
  useRichNodeNavigationGuard({
    dirty: hasUnsavedEdits,
    saving: status === "saving",
    fullscreen: fullscreenState.fullscreen,
    message: messages.richNodes.discardChanges,
    requestConfirmation: (proceed) => setPendingNavigation(() => proceed),
  });
  // React Flow's `useNodesState`/`useEdgesState` (and `workflowSettings`) are
  // seeded from the server document only at mount, so a workflow edited
  // elsewhere — another tab, an agent's OpenAPI write — used to stay stale on
  // screen until a full page reload.
  useServerDocumentSync({
    apply: (document: WorkflowDocument) => {
      setPendingRevealId(null);
      setNodes(
        document.nodes.map((workflowNode) => ({
          id: workflowNode.id,
          type: "workflowStep" as const,
          position: workflowNode.position,
          data: workflowNodeData(workflowNode),
        })),
      );
      setEdges(toWorkflowEdges(document.edges));
      setWorkflowSettings(document.settings);
      // Selections can point at steps/edges the incoming document dropped.
      setSelectedId(document.nodes[0]?.id ?? null);
      setSelectedEdgeId(null);
    },
    getLocalDocument: () => ({
      version: 2 as const,
      nodes: nodes.map((entry) => persistedWorkflowNode(entry, messages)),
      edges: persistedWorkflowEdges(edges),
      settings: workflowSettings,
    }),
    node,
    serverDocument: workflowDocument,
    status: visibleStatus,
  });
  const selectedNode = nodes.find((entry) => entry.id === selectedId) ?? null;
  const selectedEdge = edges.find((entry) => entry.id === selectedEdgeId) ?? null;
  // A trigger's event name that is neither Manual nor a record event (demo
  // graphs use e.g. `lead.submitted`) stays a selectable option — both the
  // current value and the saved one, so switching away and back loses nothing.
  const savedSelectedNode = workflowDocument.nodes.find((entry) => entry.id === selectedId);
  const customTriggerEvent =
    selectedNode?.data.kind === "trigger"
      ? ([
          selectedNode.data.eventName,
          savedSelectedNode?.kind === "trigger" ? savedSelectedNode.eventName : "",
        ].find((name) => name !== "" && name !== "manual" && !isWorkflowRecordEvent(name)) ?? null)
      : null;

  const onNodesChange = useCallback(
    (changes: NodeChange<WorkflowFlowNode>[]) => {
      const selection = changes.find((change) => change.type === "select" && change.selected);
      if (selection?.type === "select" && selection.selected && !invalidFields) {
        setSelectedId(selection.id);
        setSelectedEdgeId(null);
        setPendingRevealId(null);
      } else if (!invalidFields) {
        const deselected = changes.filter((change) => change.type === "select" && !change.selected);
        setSelectedId((current) =>
          deselected.some((change) => change.type === "select" && change.id === current)
            ? null
            : current,
        );
      }
      applyNodeChanges(
        invalidFields ? changes.filter((change) => change.type !== "select") : changes,
      );
      if (changes.some((change) => change.type === "remove" && change.id === pendingRevealId)) {
        setPendingRevealId(null);
      }
      if (changes.some((change) => change.type === "position" || change.type === "remove"))
        markDirty();
    },
    [applyNodeChanges, invalidFields, markDirty, pendingRevealId],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange<Edge>[]) => {
      const selection = changes.find((change) => change.type === "select" && change.selected);
      if (selection?.type === "select" && selection.selected && !invalidFields) {
        setSelectedId(null);
        setSelectedEdgeId(selection.id);
        setPendingRevealId(null);
      } else if (!invalidFields) {
        const deselected = changes.filter((change) => change.type === "select" && !change.selected);
        setSelectedEdgeId((current) =>
          deselected.some((change) => change.type === "select" && change.id === current)
            ? null
            : current,
        );
      }
      applyEdgeChanges(
        invalidFields ? changes.filter((change) => change.type !== "select") : changes,
      );
      if (changes.some((change) => change.type === "add" || change.type === "remove")) markDirty();
    },
    [applyEdgeChanges, invalidFields, markDirty],
  );

  const fieldsAreValid = () => {
    if (!invalidFields) return true;
    window.alert(messages.richNodes.updateRecordFieldsInvalid);
    return false;
  };

  const addNode = () => {
    if (readOnly || !fieldsAreValid()) return;
    // Short, because people write this id in formulas.
    let id = newId("step").slice(0, 13);
    while (nodes.some((node) => node.id === id)) id = newId("step").slice(0, 13);
    const canvas = canvasRef.current;
    const viewport = getViewport();
    const position = getNewWorkflowNodePosition(nodes, selectedId, {
      x: ((canvas?.clientWidth ?? 0) / 2 - viewport.x) / viewport.zoom,
      y: ((canvas?.clientHeight ?? 0) / 2 - viewport.y) / viewport.zoom,
    });
    const next: WorkflowFlowNode = {
      id,
      type: "workflowStep",
      selected: true,
      position,
      data: {
        kind: "webhook",
        label: fmt(messages.richNodes.stepNumber, { number: nodes.length + 1 }),
        description: "",
        eventName: "manual",
        baseId: "",
        fieldSlug: "",
        toValue: "",
        schedule: null,
        hookToken: "",
        method: "POST",
        url: "",
        headers: [],
        signingSecret: "",
        webhookRuleId: "",
        functionName: "",
        code: "",
        runIn: "server",
        language: "javascript",
        packages: "",
        secrets: [],
        agent: WorkflowAgentStepFieldsSchema.parse({}),
        expression: "",
        duration: 1,
        unit: "hours",
        approver: "",
        allowAgents: false,
        actionName: "",
        fields: {},
        targetRecordId: "",
        viewId: "",
        limit: null,
        forEach: false,
        outcome: "completed",
      },
    };
    setNodes((current) => [
      ...current.map((entry) => (entry.selected ? { ...entry, selected: false } : entry)),
      next,
    ]);
    setEdges((current) => current.map((edge) => ({ ...edge, selected: false })));
    setPendingRevealId(id);
    setSelectedId(id);
    setSelectedEdgeId(null);
    setAsideTab("configure");
    markDirty();
  };

  const deleteSelected = () => {
    if (readOnly || !fieldsAreValid() || status === "saving") return;
    if (selectedId || selectedEdgeId) setPendingDelete(true);
  };

  const confirmDelete = () => {
    let nextNodes = nodes;
    let nextEdges = edges;
    if (readOnly) return;
    if (selectedEdgeId) {
      nextEdges = edges.filter((edge) => edge.id !== selectedEdgeId);
      setSelectedEdgeId(null);
    } else if (selectedId) {
      if (selectedId === pendingRevealId) setPendingRevealId(null);
      nextNodes = nodes.filter((entry) => entry.id !== selectedId);
      nextEdges = edges.filter((edge) => edge.source !== selectedId && edge.target !== selectedId);
      setSelectedId(null);
    } else {
      return;
    }
    setNodes(nextNodes);
    setEdges(nextEdges);
    markDirty();
    setPendingDelete(false);
  };

  const updateSelected = (patch: WorkflowNodePatch) => {
    if (readOnly || !selectedId) return;
    setNodes((current) =>
      current.map((entry) => {
        if (entry.id !== selectedId) return entry;
        const kind =
          patch.kind && WORKFLOW_NODE_KINDS.includes(patch.kind) ? patch.kind : entry.data.kind;
        const method = patch.method ?? entry.data.method;
        return {
          ...entry,
          data: {
            ...entry.data,
            kind,
            method,
            label: patch.label ?? entry.data.label,
            description: patch.description ?? entry.data.description,
            eventName: patch.eventName ?? entry.data.eventName,
            baseId: patch.baseId ?? entry.data.baseId,
            fieldSlug: patch.fieldSlug ?? entry.data.fieldSlug,
            toValue: patch.toValue ?? entry.data.toValue,
            // Becoming a schedule saves the defaults the panel shows, in the
            // editor's own time zone, not whatever the schema falls back to.
            schedule:
              patch.schedule ??
              entry.data.schedule ??
              (patch.eventName === WORKFLOW_SCHEDULE_EVENT
                ? WorkflowScheduleSchema.parse({ timezone: localTimeZone() })
                : null),
            url: patch.url ?? entry.data.url,
            headers: patch.headers ?? entry.data.headers,
            signingSecret: patch.signingSecret ?? entry.data.signingSecret,
            webhookRuleId: patch.webhookRuleId ?? entry.data.webhookRuleId,
            functionName: patch.functionName ?? entry.data.functionName,
            code: patch.code ?? entry.data.code,
            runIn: patch.runIn ?? entry.data.runIn,
            language: patch.language ?? entry.data.language,
            packages: patch.packages ?? entry.data.packages,
            secrets: patch.secrets ?? entry.data.secrets,
            agent: patch.agent ?? entry.data.agent,
            // Becoming a webhook trigger gets a URL at once, so it can be copied.
            hookToken:
              patch.hookToken ??
              (entry.data.hookToken ||
                (patch.eventName === WORKFLOW_WEBHOOK_EVENT ? newWorkflowHookToken() : "")),
            expression: patch.expression ?? entry.data.expression,
            duration: typeof patch.duration === "number" ? patch.duration : entry.data.duration,
            unit:
              patch.unit === "minutes" || patch.unit === "hours" || patch.unit === "days"
                ? patch.unit
                : entry.data.unit,
            approver: patch.approver ?? entry.data.approver,
            allowAgents: patch.allowAgents ?? entry.data.allowAgents,
            actionName: patch.actionName ?? entry.data.actionName,
            fields: patch.fields ?? entry.data.fields,
            targetRecordId: patch.targetRecordId ?? entry.data.targetRecordId,
            viewId: patch.viewId ?? entry.data.viewId,
            limit: patch.limit !== undefined ? patch.limit : entry.data.limit,
            forEach: patch.forEach ?? entry.data.forEach,
            outcome: patch.outcome ?? entry.data.outcome,
          },
        };
      }),
    );
    markDirty();
  };

  const updateSelectedEdge = (patch: { label?: string; outcome?: string }) => {
    if (readOnly || !selectedEdgeId) return;
    setEdges((current) =>
      current.map((edge) =>
        edge.id === selectedEdgeId
          ? {
              ...edge,
              label: patch.label ?? edge.label,
              data: { ...edge.data, outcome: patch.outcome ?? edge.data?.outcome ?? "default" },
            }
          : edge,
      ),
    );
    markDirty();
  };

  const updateWorkflowSettings = (patch: Partial<WorkflowSettings>) => {
    if (readOnly) return;
    setWorkflowSettings((current) => ({ ...current, ...patch }));
    markDirty();
  };

  const selectCanvasItem = (nodeId: string | null, edgeId: string | null) => {
    if (nodeId === selectedId && edgeId === selectedEdgeId) return;
    if (invalidFields) {
      // React Flow also changes selection during the click (after our callback
      // for pane clicks). Keep its selection in sync with the inspector.
      queueMicrotask(() => {
        setNodes((items) => items.map((item) => ({ ...item, selected: item.id === selectedId })));
        setEdges((items) =>
          items.map((item) => ({ ...item, selected: item.id === selectedEdgeId })),
        );
      });
      return;
    }
    setSelectedId(nodeId);
    setSelectedEdgeId(edgeId);
    setPendingRevealId(null);
  };

  const showRuns = () => {
    // A manual open starts a fresh selection, even after visiting a specific run.
    if (parseWorkflowRunLink(window.location.hash).openRuns) {
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname + window.location.search,
      );
    }
    resetRunSelection.current?.();
    if (fullscreenState.fullscreen) fullscreenState.setFullscreen(false);
    setAsideTab("runs");
  };

  const openRuns = () => {
    if (!fieldsAreValid()) return;
    showRuns();
  };

  const saveGraph = () => {
    if (readOnly || !fieldsAreValid()) return;
    const document: WorkflowDocument = {
      version: 2,
      nodes: nodes.map((entry) => persistedWorkflowNode(entry, messages)),
      edges: persistedWorkflowEdges(edges),
      settings: workflowSettings,
    };
    save(document);
  };

  return (
    <RichNodeShell
      readOnly={readOnly}
      reviewRequestId={reviewRequestId}
      actions={
        <>
          {/* Icon-only, like the rest of this cluster. A visible label used to
              sit inside this fixed-size square and spill over the save status
              and the delete button; giving it real width instead squeezes the
              breadcrumb out whenever the side panel is open. */}
          {isAnonymous ? null : (
            <Button
              aria-label={messages.workflowRuns.runWorkflow}
              className="size-7 shrink-0 overflow-hidden sm:size-8"
              data-workflow-run-open=""
              onClick={openRuns}
              size="icon"
              title={messages.workflowRuns.runWorkflow}
              type="button"
              variant="outline"
            >
              <Play className="size-3.5" />
            </Button>
          )}
          {/* Add step and Delete move into the "•••" menu on a phone (see
              `menuActions` below); Run stays, it is what the page is for. */}
          <Button
            aria-label={messages.richNodes.addStep}
            className="size-7 shrink-0 overflow-hidden max-sm:hidden sm:size-8"
            disabled={readOnly}
            onClick={addNode}
            size="icon"
            title={messages.richNodes.addStep}
            type="button"
            variant="outline"
          >
            <Plus className="size-3.5" />
          </Button>
          <Button
            aria-label={messages.richNodes.deleteSelection}
            className="size-7 shrink-0 overflow-hidden max-sm:hidden sm:size-8"
            disabled={readOnly || (!selectedId && !selectedEdgeId)}
            onClick={deleteSelected}
            size="icon"
            title={messages.richNodes.deleteSelection}
            type="button"
            variant="ghost"
          >
            <Trash2 className="size-3.5" />
          </Button>
        </>
      }
      menuActions={
        <>
          <DropdownMenuItem className="sm:hidden" disabled={readOnly} onSelect={addNode}>
            <Plus className="mr-2 size-3.5" />
            {messages.richNodes.addStep}
          </DropdownMenuItem>
          <DropdownMenuItem
            className="sm:hidden"
            disabled={readOnly || (!selectedId && !selectedEdgeId)}
            onSelect={deleteSelected}
          >
            <Trash2 className="mr-2 size-3.5" />
            {messages.richNodes.deleteSelection}
          </DropdownMenuItem>
        </>
      }
      error={error}
      fullscreenState={fullscreenState}
      node={node}
      nodeType="workflow"
      onSave={saveGraph}
      orpc={orpc}
      status={visibleStatus}
    >
      <div
        ref={layoutRef}
        style={
          {
            "--workflow-panel-width": `min(${asideWidth}px, max(200px, calc(100% - 200px)))`,
          } as CSSProperties
        }
        className={
          isAnonymous || fullscreenState.fullscreen
            ? "grid h-full min-h-0 grid-cols-1"
            : "relative grid h-full min-h-0 grid-cols-[minmax(0,1fr)_var(--workflow-panel-width)] max-md:grid-cols-1 max-md:grid-rows-[minmax(18rem,1fr)_auto]"
        }
      >
        <div className="flex min-h-0 flex-col">
          <p
            className="flex shrink-0 items-center gap-1.5 border-border/60 border-b bg-muted/30 px-3 py-1.5 text-muted-foreground text-xs"
            data-workflow-freshness-note=""
            role="note"
          >
            <Info aria-hidden="true" className="size-3.5 shrink-0" />
            <span>{messages.richNodes.notExecutedNote}</span>
          </p>
          <div className="min-h-0 flex-1" ref={canvasRef}>
            <WorkflowRunHighlightContext.Provider value={runHighlight ?? EMPTY_RUN_HIGHLIGHT}>
              <WorkflowMemberNamesContext.Provider value={memberNames}>
                <WorkflowAgentNamesContext.Provider value={agentNames}>
                  <WorkflowCanvas
                    edges={edges}
                    nodes={nodes}
                    onDeleteSelection={() => {
                      if (
                        nodes.some((item) => item.selected) ||
                        edges.some((item) => item.selected)
                      )
                        deleteSelected();
                    }}
                    onConnect={(connection) => {
                      if (readOnly) return;
                      setEdges((current) =>
                        addEdge(
                          { ...connection, type: "smoothstep", data: { outcome: "default" } },
                          current,
                        ),
                      );
                      markDirty();
                    }}
                    onEdgeClick={(_, selected) => selectCanvasItem(null, selected.id)}
                    onEdgesChange={onEdgesChange}
                    onNodeClick={(event, selected) => {
                      if ((event.target as Element).closest(".nodrag, [role='menu']")) return;
                      selectCanvasItem(selected.id, null);
                    }}
                    onNodesChange={onNodesChange}
                    onPaneClick={() => selectCanvasItem(null, null)}
                    readOnly={readOnly}
                  />
                </WorkflowAgentNamesContext.Provider>
              </WorkflowMemberNamesContext.Provider>
            </WorkflowRunHighlightContext.Provider>
          </div>
        </div>
        {!isAnonymous && !fullscreenState.fullscreen ? (
          <div
            aria-label={messages.sidePanel.resize}
            aria-orientation="vertical"
            aria-valuemin={200}
            aria-valuemax={asideMaxWidth}
            aria-valuenow={Math.min(asideWidth, asideMaxWidth)}
            className="absolute inset-y-0 right-[var(--workflow-panel-width)] z-10 hidden w-3 translate-x-1/2 cursor-col-resize touch-none hover:bg-accent/50 focus-visible:bg-accent md:block"
            data-workflow-panel-resize=""
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
              const rect = layoutRef.current?.getBoundingClientRect();
              if (rect)
                setAsideWidth(
                  Math.max(200, Math.min(800, rect.width - 200, rect.right - event.clientX)),
                );
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const max = Math.max(
                200,
                Math.min(800, (layoutRef.current?.clientWidth ?? 1000) - 200),
              );
              setAsideWidth((width) =>
                Math.max(
                  200,
                  Math.min(max, Math.min(width, max) + (event.key === "ArrowLeft" ? 20 : -20)),
                ),
              );
            }}
            role="separator"
            tabIndex={0}
          />
        ) : null}
        <aside
          aria-label={messages.richNodes.configuration}
          data-workflow-configuration=""
          className={
            isAnonymous || fullscreenState.fullscreen
              ? "hidden"
              : "min-h-0 overflow-y-auto border-border/60 border-l bg-background p-3 max-md:max-h-64 max-md:border-l-0 max-md:border-t"
          }
        >
          <Tabs
            onValueChange={(value) => {
              if (value === "runs") {
                if (fieldsAreValid()) showRuns();
              } else setAsideTab("configure");
            }}
            value={isAnonymous ? "configure" : asideTab}
          >
            {isAnonymous ? null : (
              <TabsList className={`${PREVIEW_DETAIL_TAB_LIST_CLASS} mb-3`}>
                <TabsTrigger
                  className={PREVIEW_DETAIL_TAB_TRIGGER_CLASS}
                  data-workflow-aside-tab="configure"
                  value="configure"
                >
                  {messages.richNodes.configureTab}
                </TabsTrigger>
                <TabsTrigger
                  className={PREVIEW_DETAIL_TAB_TRIGGER_CLASS}
                  data-workflow-aside-tab="runs"
                  value="runs"
                >
                  {messages.richNodes.runsTab}
                </TabsTrigger>
              </TabsList>
            )}
            <TabsContent className="m-0" value="configure">
              <fieldset disabled={readOnly}>
                {selectedEdge ? (
                  <div className="grid gap-3">
                    <label
                      className="grid gap-1.5 text-muted-foreground text-xs"
                      htmlFor="rich-edge-label"
                    >
                      {messages.richNodes.edgeLabel}
                      <Input
                        id="rich-edge-label"
                        onChange={(event) => updateSelectedEdge({ label: event.target.value })}
                        value={typeof selectedEdge.label === "string" ? selectedEdge.label : ""}
                      />
                    </label>
                    <label
                      className="grid gap-1.5 text-muted-foreground text-xs"
                      htmlFor="rich-edge-outcome"
                    >
                      {messages.richNodes.edgeOutcome}
                      <Input
                        id="rich-edge-outcome"
                        onChange={(event) =>
                          updateSelectedEdge({ outcome: event.target.value || "default" })
                        }
                        placeholder={messages.richNodes.defaultOutcome}
                        value={
                          selectedEdge.data?.outcome === "default"
                            ? ""
                            : String(selectedEdge.data?.outcome ?? "")
                        }
                      />
                    </label>
                  </div>
                ) : selectedNode ? (
                  <div className="grid gap-3">
                    <label
                      className="grid gap-1.5 text-muted-foreground text-xs"
                      htmlFor="rich-node-label"
                    >
                      {messages.richNodes.label}
                      <Input
                        id="rich-node-label"
                        onChange={(event) => updateSelected({ label: event.target.value })}
                        value={String(selectedNode.data.label)}
                      />
                    </label>
                    <WorkflowStepReference stepId={selectedNode.id} />
                    <label className="grid gap-1.5 text-muted-foreground text-xs">
                      {messages.richNodes.type}
                      <select
                        className="h-9 border border-input bg-card px-3 text-foreground text-sm"
                        onChange={(event) =>
                          updateSelected({ kind: event.target.value as WorkflowNodeKind })
                        }
                        value={String(selectedNode.data.kind)}
                      >
                        <option value="trigger">{messages.richNodes.trigger}</option>
                        <option value="webhook">{messages.richNodes.webhook}</option>
                        <option value="function">{messages.richNodes.function}</option>
                        <option value="agent">{messages.richNodes.agent}</option>
                        <option value="condition">{messages.richNodes.condition}</option>
                        <option value="wait">{messages.richNodes.wait}</option>
                        <option value="approval">{messages.richNodes.approval}</option>
                        <option value="action">{messages.richNodes.action}</option>
                        <option value="end">{messages.richNodes.end}</option>
                      </select>
                    </label>
                    <label
                      className="grid gap-1.5 text-muted-foreground text-xs"
                      htmlFor="rich-node-description"
                    >
                      {messages.richNodes.description}
                      <Textarea
                        id="rich-node-description"
                        onChange={(event) => updateSelected({ description: event.target.value })}
                        rows={3}
                        value={String(selectedNode.data.description)}
                      />
                    </label>
                    {selectedNode.data.kind === "webhook" ? (
                      <>
                        <WorkflowRequestFields
                          idPrefix="rich-node-webhook"
                          method={selectedNode.data.method}
                          onChange={updateSelected}
                          url={String(selectedNode.data.url)}
                          urlLabel={messages.richNodes.url}
                          urlPlaceholder="https://example.com/webhook"
                        />
                        <WorkflowWebhookHeaders
                          onChange={(headers) => updateSelected({ headers })}
                          value={selectedNode.data.headers}
                        />
                        <p
                          className="text-[11px] leading-snug text-muted-foreground/80"
                          data-workflow-webhook-secrets-tip=""
                        >
                          {fmt(messages.schedules.callSecretsTip, { example: "{{secrets.NAME}}" })}
                        </p>
                        <WorkflowWebhookSigning
                          onChange={(signingSecret) => updateSelected({ signingSecret })}
                          value={selectedNode.data.signingSecret}
                        />
                        <p
                          className="text-[11px] leading-snug text-muted-foreground/80"
                          data-workflow-webhook-hint=""
                        >
                          {messages.richNodes.webhookHint}
                        </p>
                      </>
                    ) : null}
                    {selectedNode.data.kind === "trigger" ? (
                      <>
                        <label
                          className="grid gap-1.5 text-muted-foreground text-xs"
                          htmlFor="rich-node-event-name"
                        >
                          {messages.richNodes.eventName}
                          <select
                            aria-describedby="rich-node-event-hint"
                            className="h-9 border border-input bg-card px-3 text-foreground text-sm"
                            data-workflow-trigger-event=""
                            id="rich-node-event-name"
                            onChange={(event) => updateSelected({ eventName: event.target.value })}
                            value={selectedNode.data.eventName || "manual"}
                          >
                            <option value="manual">{messages.richNodes.manual}</option>
                            <option value="record.created">
                              {messages.richNodes.eventRecordCreated}
                            </option>
                            <option value="record.updated">
                              {messages.richNodes.eventRecordUpdated}
                            </option>
                            <option value={WORKFLOW_SCHEDULE_EVENT}>
                              {messages.richNodes.eventSchedule}
                            </option>
                            <option value={WORKFLOW_WEBHOOK_EVENT}>
                              {messages.richNodes.eventWebhook}
                            </option>
                            {customTriggerEvent ? (
                              <option value={customTriggerEvent}>
                                {fmt(messages.richNodes.customEventOption, {
                                  name: customTriggerEvent,
                                })}
                              </option>
                            ) : null}
                          </select>
                          <span
                            className="text-[11px] leading-snug text-muted-foreground/80"
                            id="rich-node-event-hint"
                          >
                            {messages.richNodes.triggerEventHint}
                          </span>
                        </label>
                        {isWorkflowRecordEvent(selectedNode.data.eventName) ? (
                          <>
                            <WorkflowTriggerBasePicker
                              id="rich-node-trigger-base"
                              // Another Base has other fields: start the filter over.
                              onChange={(baseId) =>
                                updateSelected({ baseId, fieldSlug: "", toValue: "" })
                              }
                              orpc={orpc}
                              value={selectedNode.data.baseId}
                            />
                            <WorkflowTriggerFieldFilter
                              baseId={selectedNode.data.baseId}
                              onChange={(filter) => updateSelected(filter)}
                              orpc={orpc}
                              value={{
                                fieldSlug: selectedNode.data.fieldSlug,
                                toValue: selectedNode.data.toValue,
                              }}
                            />
                          </>
                        ) : null}
                        {selectedNode.data.eventName === WORKFLOW_WEBHOOK_EVENT &&
                        selectedNode.data.hookToken ? (
                          <WorkflowHookUrl
                            armed={workflowSettings.executionMode === "event"}
                            onRegenerate={() =>
                              updateSelected({ hookToken: newWorkflowHookToken() })
                            }
                            token={selectedNode.data.hookToken}
                            workflowNodeId={node.id}
                          />
                        ) : null}
                        {selectedNode.data.eventName === WORKFLOW_SCHEDULE_EVENT ? (
                          <WorkflowScheduleSettings
                            armed={workflowSettings.executionMode === "event"}
                            onChange={(schedule) => updateSelected({ schedule })}
                            value={selectedNode.data.schedule}
                          />
                        ) : null}
                      </>
                    ) : null}
                    {selectedNode.data.kind === "function" ? (
                      <>
                        <WorkflowFunctionRunIn
                          onChange={updateSelected}
                          value={{
                            runIn: selectedNode.data.runIn,
                            language: selectedNode.data.language,
                            packages: selectedNode.data.packages,
                          }}
                        />
                        <WorkflowCodeField
                          examples={CODE_EXAMPLES}
                          id="rich-node-function-code"
                          label={messages.richNodes.functionCode}
                          language={selectedNode.data.language}
                          onChange={(code) => updateSelected({ code })}
                          runIn={selectedNode.data.runIn}
                          value={String(selectedNode.data.code)}
                        />
                        <WorkflowSecretNames
                          onChange={(secrets) => updateSelected({ secrets })}
                          value={selectedNode.data.secrets}
                        />
                        {/* Saved rules run in the app's own sandbox only. */}
                        {selectedNode.data.runIn === "sandbox" ? null : (
                          <>
                            <p className="pt-1 font-medium text-foreground text-xs">
                              {messages.richNodes.savedFunction}
                            </p>
                            <label
                              className="grid gap-1.5 text-muted-foreground text-xs"
                              htmlFor="rich-node-webhook-rule-id"
                            >
                              {messages.richNodes.webhookRuleId}
                              <Input
                                id="rich-node-webhook-rule-id"
                                onChange={(event) =>
                                  updateSelected({ webhookRuleId: event.target.value })
                                }
                                placeholder="whr_..."
                                value={String(selectedNode.data.webhookRuleId)}
                              />
                            </label>
                            <label
                              className="grid gap-1.5 text-muted-foreground text-xs"
                              htmlFor="rich-node-function-name"
                            >
                              {messages.richNodes.functionName}
                              <Input
                                id="rich-node-function-name"
                                onChange={(event) =>
                                  updateSelected({ functionName: event.target.value })
                                }
                                value={String(selectedNode.data.functionName)}
                              />
                            </label>
                            <p
                              className="text-[11px] leading-snug text-muted-foreground/80"
                              data-workflow-function-hint=""
                            >
                              {messages.richNodes.functionHint}
                            </p>
                          </>
                        )}
                      </>
                    ) : null}
                    {selectedNode.data.kind === "agent" ? (
                      <>
                        <WorkflowAgentStepSettings
                          onChange={(patch) =>
                            updateSelected({ agent: { ...selectedNode.data.agent, ...patch } })
                          }
                          orpc={orpc}
                          value={selectedNode.data.agent}
                        />
                        <p
                          className="text-[11px] leading-snug text-muted-foreground/80"
                          data-workflow-agent-hint=""
                        >
                          {messages.schedules.agentStepHint}
                        </p>
                      </>
                    ) : null}
                    {selectedNode.data.kind === "condition" ? (
                      <label
                        className="grid gap-1.5 text-muted-foreground text-xs"
                        htmlFor="rich-node-expression"
                      >
                        {messages.richNodes.expression}
                        <Textarea
                          id="rich-node-expression"
                          onChange={(event) => updateSelected({ expression: event.target.value })}
                          placeholder="input.score >= 80"
                          rows={3}
                          value={String(selectedNode.data.expression)}
                        />
                      </label>
                    ) : null}
                    {selectedNode.data.kind === "wait" ? (
                      <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-2">
                        <label
                          className="grid gap-1.5 text-muted-foreground text-xs"
                          htmlFor="rich-node-duration"
                        >
                          {messages.richNodes.duration}
                          <Input
                            id="rich-node-duration"
                            min={0}
                            onChange={(event) =>
                              updateSelected({ duration: Number(event.target.value) || 0 })
                            }
                            type="number"
                            value={Number(selectedNode.data.duration)}
                          />
                        </label>
                        <label className="grid gap-1.5 text-muted-foreground text-xs">
                          {messages.richNodes.unit}
                          <select
                            className="h-9 border border-input bg-card px-2 text-foreground text-sm"
                            onChange={(event) =>
                              updateSelected({
                                unit: event.target.value as WorkflowNodeFields["unit"],
                              })
                            }
                            value={String(selectedNode.data.unit)}
                          >
                            <option value="minutes">{messages.richNodes.minutes}</option>
                            <option value="hours">{messages.richNodes.hours}</option>
                            <option value="days">{messages.richNodes.days}</option>
                          </select>
                        </label>
                      </div>
                    ) : null}
                    {selectedNode.data.kind === "approval" ? (
                      <>
                        <div className="grid gap-1.5 text-muted-foreground text-xs">
                          <label htmlFor="rich-node-approver">{messages.richNodes.approver}</label>
                          <Input
                            aria-describedby="rich-node-approver-hint"
                            id="rich-node-approver"
                            onChange={(event) => updateSelected({ approver: event.target.value })}
                            placeholder="lead@example.com"
                            value={String(selectedNode.data.approver)}
                          />
                          <WorkflowApproverPicker
                            onChange={(approver) => updateSelected({ approver })}
                            orpc={orpc}
                            value={String(selectedNode.data.approver)}
                          />
                          <span
                            className="text-[11px] leading-snug text-muted-foreground/80"
                            id="rich-node-approver-hint"
                          >
                            {messages.richNodes.approverHint}
                          </span>
                        </div>
                        <label className="flex items-start gap-2 text-muted-foreground text-xs">
                          <input
                            checked={selectedNode.data.allowAgents}
                            className="mt-0.5"
                            data-workflow-allow-agents=""
                            onChange={(event) =>
                              updateSelected({ allowAgents: event.target.checked })
                            }
                            type="checkbox"
                          />
                          <span className="grid gap-1">
                            {messages.richNodes.allowAgents}
                            <span className="text-[11px] leading-snug text-muted-foreground/80">
                              {messages.richNodes.allowAgentsHint}
                            </span>
                          </span>
                        </label>
                      </>
                    ) : null}
                    {selectedNode.data.kind === "action" ? (
                      <WorkflowActionSettings
                        actionName={selectedNode.data.actionName}
                        baseId={selectedNode.data.baseId}
                        fields={selectedNode.data.fields}
                        find={{
                          viewId: selectedNode.data.viewId,
                          limit: selectedNode.data.limit,
                          forEach: selectedNode.data.forEach,
                        }}
                        onChange={updateSelected}
                        onInvalidFieldsChange={setInvalidFields}
                        orpc={orpc}
                        stepId={selectedNode.id}
                        targetRecordId={selectedNode.data.targetRecordId}
                      />
                    ) : null}
                    {selectedNode.data.kind === "end" ? (
                      <label
                        className="grid gap-1.5 text-muted-foreground text-xs"
                        htmlFor="rich-node-outcome"
                      >
                        {messages.richNodes.outcome}
                        <Input
                          id="rich-node-outcome"
                          onChange={(event) =>
                            updateSelected({ outcome: event.target.value || "completed" })
                          }
                          placeholder={messages.richNodes.completed}
                          value={
                            selectedNode.data.outcome === "completed"
                              ? ""
                              : String(selectedNode.data.outcome)
                          }
                        />
                      </label>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-muted-foreground text-xs">
                    {messages.richNodes.selectStepOrEdge}
                  </p>
                )}
                <div className="mt-4 grid gap-3 border-border/60 border-t pt-4">
                  <h3 className="font-medium text-foreground text-xs">
                    {messages.richNodes.workflowSettings}
                  </h3>
                  <label className="grid gap-1.5 text-muted-foreground text-xs">
                    {messages.richNodes.executionMode}
                    <select
                      aria-describedby="rich-workflow-execution-mode-hint"
                      className="h-9 border border-input bg-card px-3 text-foreground text-sm"
                      onChange={(event) =>
                        updateWorkflowSettings({
                          executionMode: event.target.value === "event" ? "event" : "manual",
                        })
                      }
                      value={workflowSettings.executionMode}
                    >
                      <option value="manual">{messages.richNodes.manual}</option>
                      <option value="event">{messages.richNodes.event}</option>
                    </select>
                    <span
                      className="text-[11px] leading-snug text-muted-foreground/80"
                      id="rich-workflow-execution-mode-hint"
                    >
                      {messages.richNodes.executionModeHint}
                    </span>
                  </label>
                  <label className="grid gap-1.5 text-muted-foreground text-xs">
                    {messages.richNodes.errorPolicy}
                    <select
                      className="h-9 border border-input bg-card px-3 text-foreground text-sm"
                      onChange={(event) =>
                        updateWorkflowSettings({
                          errorPolicy: event.target.value === "continue" ? "continue" : "stop",
                        })
                      }
                      value={workflowSettings.errorPolicy}
                    >
                      <option value="stop">{messages.richNodes.stop}</option>
                      <option value="continue">{messages.richNodes.continue}</option>
                    </select>
                  </label>
                  <label
                    className="grid gap-1.5 text-muted-foreground text-xs"
                    htmlFor="rich-workflow-concurrency"
                  >
                    {messages.richNodes.concurrency}
                    <Input
                      aria-describedby="rich-workflow-concurrency-hint"
                      id="rich-workflow-concurrency"
                      max={50}
                      min={1}
                      onChange={(event) =>
                        updateWorkflowSettings({
                          concurrency: Math.max(1, Math.min(50, Number(event.target.value) || 1)),
                        })
                      }
                      type="number"
                      value={workflowSettings.concurrency}
                    />
                    <span
                      className="text-[11px] leading-snug text-muted-foreground/80"
                      id="rich-workflow-concurrency-hint"
                    >
                      {messages.richNodes.concurrencyHint}
                    </span>
                  </label>
                  <label
                    className="grid gap-1.5 text-muted-foreground text-xs"
                    htmlFor="rich-workflow-timeout"
                  >
                    {messages.richNodes.timeoutMs}
                    <Input
                      id="rich-workflow-timeout"
                      max={300000}
                      min={1000}
                      onChange={(event) =>
                        updateWorkflowSettings({
                          timeoutMs: Math.max(
                            1000,
                            Math.min(300000, Number(event.target.value) || 30000),
                          ),
                        })
                      }
                      type="number"
                      value={workflowSettings.timeoutMs}
                    />
                  </label>
                </div>
              </fieldset>
            </TabsContent>
            {isAnonymous ? null : (
              <TabsContent className="m-0" value="runs">
                <WorkflowRunsPanel
                  resetSelectionRef={resetRunSelection}
                  hasUnsavedChanges={status !== "saved"}
                  onHighlightChange={setRunHighlight}
                  orpc={orpc}
                  steps={savedSteps}
                  workflowNodeId={node.id}
                />
              </TabsContent>
            )}
          </Tabs>
        </aside>
      </div>
      <AlertDialog
        open={pendingNavigation !== null || pendingDelete}
        onOpenChange={(open) => {
          if (!open) {
            setPendingNavigation(null);
            setPendingDelete(false);
          }
        }}
      >
        <AlertDialogContent className="w-[calc(100%-2rem)] max-w-[416px] gap-0 rounded-lg p-6 font-sans">
          <AlertDialogHeader className="space-y-3 text-left">
            <AlertDialogTitle className="flex items-center gap-2 font-sans text-base font-semibold">
              <span
                aria-hidden="true"
                className="flex size-[18px] shrink-0 items-center justify-center rounded-full bg-destructive text-xs font-bold text-destructive-foreground"
              >
                !
              </span>
              {pendingDelete
                ? messages.workflowRuns.deleteStepTitle
                : messages.workflowRuns.unsavedWorkflowTitle}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[13px] text-foreground">
              {pendingDelete
                ? selectedEdgeId
                  ? messages.workflowRuns.deleteEdgeBody
                  : messages.workflowRuns.deleteStepBody
                : messages.workflowRuns.confirmSwitchUnsavedStep}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="mt-10 flex-row justify-end gap-2 space-x-0">
            <AlertDialogCancel className="mt-0 h-8 border-0 bg-transparent px-4 shadow-none hover:bg-muted">
              {messages.common.cancel}
            </AlertDialogCancel>
            <AlertDialogAction
              className="h-8 bg-primary px-4 text-primary-foreground hover:bg-primary/90"
              onClick={() => {
                if (pendingDelete) {
                  confirmDelete();
                  return;
                }
                if (pendingNavigation) {
                  setPendingNavigation(null);
                  pendingNavigation();
                  return;
                }
              }}
            >
              {messages.workflowRuns.confirmSwitch}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </RichNodeShell>
  );
}

interface GraphDetailViewProps {
  orpc: BusabaseQueryUtils;
  slug: string | null;
  onNodeLoaded?: NodeDetailProps["onNodeLoaded"];
}

export function WorkflowDetailView({ orpc, slug, onNodeLoaded }: GraphDetailViewProps) {
  const messages = useCoreI18n();
  const detailQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId: slug ?? "", type: "workflow" } }),
    enabled: Boolean(slug),
  });
  const detail = asNodeDetail(detailQuery.isError ? undefined : detailQuery.data, "workflow");
  useReportLoadedNode(detail?.node, onNodeLoaded);
  if (!detail) {
    return detailQuery.isLoading ? (
      <NodeDetailSkeleton />
    ) : (
      <RichNodeNotFound type={messages.nodeDetail.workflow} />
    );
  }
  return (
    <ReactFlowProvider>
      <GraphEditor
        document={detail.document}
        key={detail.node.id}
        node={detail.node}
        orpc={orpc}
        viewerPermissionLevel={detail.viewerPermissionLevel}
      />
    </ReactFlowProvider>
  );
}

function WorkflowSidePanelCanvas({
  document,
  fullscreenState,
  name,
}: {
  document: WorkflowDocument;
  fullscreenState: PreviewFullscreenState;
  name: string;
}) {
  const messages = useCoreI18n();
  const { fitView, getViewport, setViewport } = useReactFlow<WorkflowFlowNode, Edge>();
  const splitViewportRef = useRef<Viewport | null>(null);
  const wasFullscreenRef = useRef(false);
  const [nodes, , applyNodeChanges] = useNodesState<WorkflowFlowNode>(
    document.nodes.map((workflowNode) => ({
      id: workflowNode.id,
      type: "workflowStep" as const,
      position: workflowNode.position,
      data: workflowNodeData(workflowNode),
    })),
  );
  const [edges, , applyEdgeChanges] = useEdgesState(toWorkflowEdges(document.edges));

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (fullscreenState.fullscreen) {
        splitViewportRef.current = getViewport();
        void fitView({ duration: 0, maxZoom: 1, minZoom: 0.4, padding: 0.12 });
      } else if (wasFullscreenRef.current && splitViewportRef.current) {
        void setViewport(splitViewportRef.current, { duration: 0 });
      }
      wasFullscreenRef.current = fullscreenState.fullscreen;
    });
    return () => cancelAnimationFrame(frame);
  }, [fitView, fullscreenState.fullscreen, getViewport, setViewport]);

  return (
    <FullscreenPreviewSurface
      aria-label={name}
      data-visual-node-preview="workflow"
      exitLabel={messages.airapp.exitFullscreen}
      fullscreenState={fullscreenState}
      toolbar={
        <div className="flex min-h-11 items-center justify-between gap-2 border-border/60 border-b px-4 py-2">
          <span className="font-medium text-muted-foreground text-xs">
            {messages.nodeDetail.workflow}
          </span>
          <PreviewFullscreenButton
            fullscreenState={fullscreenState}
            label={messages.airapp.enterFullscreen}
          />
        </div>
      }
    >
      <WorkflowCanvas
        edges={edges}
        nodes={nodes}
        onEdgesChange={applyEdgeChanges}
        onNodesChange={applyNodeChanges}
        readOnly
      />
    </FullscreenPreviewSurface>
  );
}

/** Read-only React Flow preview kept mounted by the Side Panel tab host. */
export function WorkflowSidePanelPreview({ orpc, payload }: SidePanelTabProps) {
  const messages = useCoreI18n();
  const { nodeId } = payload as { nodeId: string };
  const fullscreenState = usePreviewFullscreen();
  const detailQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId, type: "workflow" } }),
    enabled: Boolean(nodeId),
  });
  const detail = asNodeDetail(detailQuery.isError ? undefined : detailQuery.data, "workflow");

  if (!detail) {
    return detailQuery.isLoading ? (
      <NodeDetailSkeleton />
    ) : (
      <RichNodeNotFound type={messages.nodeDetail.workflow} />
    );
  }

  return (
    <ReactFlowProvider>
      <WorkflowSidePanelCanvas
        document={detail.document}
        fullscreenState={fullscreenState}
        key={detail.node.id}
        name={detail.node.name}
      />
    </ReactFlowProvider>
  );
}
