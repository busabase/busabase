// Pure view helpers for the Schedules page and form. Isomorphic: no React, no db.
import type { AgentCatalogEntryVO } from "busabase-contract/domains/agents/types";
import {
  type WorkflowAgentStepFields,
  WorkflowAgentStepFieldsSchema,
  type WorkflowSchedule,
  WorkflowScheduleSchema,
} from "busabase-contract/domains/rich-node/types";
import type { WorkflowAgentWait, WorkflowRunStatus } from "busabase-contract/domains/workflow/run";
import type {
  CreateScheduleInput,
  ScheduleAction,
  ScheduleSaveResult,
  ScheduleVO,
} from "busabase-contract/domains/workflow/schedules";
import { fmt } from "../../../i18n/fmt";
import { normalizeAgentTargets } from "../../agents/utils/agent-targets";
import { timeZoneShortName } from "../../base/utils/date-value";
import { isHttpUrl } from "../../base/utils/embed";
import { isValidTimeZone, localTimeZone } from "./schedule";

/** The strings these helpers need, by key (a slice of `messages.schedules`). */
export interface ScheduleViewCopy {
  everyMinutes: string;
  everyHour: string;
  everyHours: string;
  everyDay: string;
  everyWeekday: string;
  whatAgent: string;
  whatAgentSkill: string;
  whatCode: string;
  whatCall: string;
  whatWorkflowOne: string;
  whatWorkflowMany: string;
  languageJavascript: string;
  languagePython: string;
  waitOnline: string;
  waitReply: string;
  waitPermission: string;
}

/** The weekday's name in `locale`; 0 is Sunday. */
export const weekdayName = (weekday: number, locale: string): string =>
  // 2026-11-01 is a Sunday.
  new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2026, 10, 1 + Math.max(0, Math.min(6, weekday)))),
  );

/**
 * "Every 15 minutes" / "Every hour" / "Every day at 09:00" / "Every Monday at
 * 09:00". Minutes and hours run on a UTC grid, so they carry no time zone; days
 * and weeks run at `at` in the schedule's zone, returned separately so the page
 * can show its abbreviation and name the zone in full on hover.
 */
export const describeScheduleWhen = (
  schedule: WorkflowSchedule,
  locale: string,
  copy: ScheduleViewCopy,
  now: Date = new Date(),
): { text: string; zone: string | null; zoneName: string | null } => {
  if (schedule.unit === "minutes") {
    return {
      text: fmt(copy.everyMinutes, { count: schedule.every }),
      zone: null,
      zoneName: null,
    };
  }
  if (schedule.unit === "hours") {
    return {
      text: schedule.every === 1 ? copy.everyHour : fmt(copy.everyHours, { count: schedule.every }),
      zone: null,
      zoneName: null,
    };
  }
  const text =
    schedule.unit === "weeks"
      ? fmt(copy.everyWeekday, {
          weekday: weekdayName(schedule.weekday, locale),
          time: schedule.at,
        })
      : fmt(copy.everyDay, { time: schedule.at });
  return {
    text,
    zone: isValidTimeZone(schedule.timezone)
      ? (timeZoneShortName(schedule.timezone, locale, now) ?? schedule.timezone)
      : schedule.timezone,
    zoneName: schedule.timezone,
  };
};

/** "in 3 hours" / "in 2 days" / "now", for a time that is due. */
export const formatTimeUntil = (iso: string, locale: string, now: Date = new Date()): string => {
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return iso;
  const seconds = Math.round((target - now.getTime()) / 1000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (seconds <= 30) return rtf.format(0, "second");
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 24 * 60 * 60],
    ["hour", 60 * 60],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (seconds >= size) return rtf.format(Math.round(seconds / size), unit);
  }
  return rtf.format(1, "minute");
};

/** "45 s" / "3 min" / "1 hr", how long a run took, in the reader's locale. */
export const formatRunDuration = (startedAt: string, endedAt: string, locale: string): string => {
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const seconds = Math.round(ms / 1000);
  const unit = (value: number, name: "second" | "minute" | "hour") =>
    new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(
      value,
    );
  if (seconds < 60) return unit(Math.max(seconds, 1), "second");
  if (seconds < 3600) return unit(Math.round(seconds / 60), "minute");
  return unit(Math.round((seconds / 3600) * 10) / 10, "hour");
};

/** The host and path of a URL, for a short label ("hooks.slack.com"). */
export const urlHost = (url: string): string => {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
};

export interface ScheduleNames {
  /** Agent display names by slug, from the Agents catalog. */
  agents: Readonly<Record<string, string>>;
  /** Skill node names by id. */
  skills: Readonly<Record<string, string>>;
}

/**
 * What a schedule does, in a line: "Agent Claude Code · Skill Morning brief/
 * modules/x.md", "Run code (Python)", "Call POST hooks.slack.com", or, for one
 * extended on its canvas, "Workflow · 4 steps".
 */
export const describeScheduleWhat = (
  item: Pick<ScheduleVO, "action" | "simple" | "stepCount">,
  copy: ScheduleViewCopy,
  names: ScheduleNames,
): string => {
  const action = item.simple ? item.action : null;
  if (!action) {
    return item.stepCount === 1
      ? copy.whatWorkflowOne
      : fmt(copy.whatWorkflowMany, { count: item.stepCount });
  }
  if (action.kind === "agent") {
    const agent = names.agents[action.agentSlug] ?? action.agentSlug;
    if (!action.skillNodeId) return fmt(copy.whatAgent, { agent });
    const skillName = names.skills[action.skillNodeId] ?? action.skillNodeId;
    const skill = action.skillFilePath ? `${skillName}/${action.skillFilePath}` : skillName;
    return fmt(copy.whatAgentSkill, { agent, skill });
  }
  if (action.kind === "function") {
    return fmt(copy.whatCode, {
      language: action.language === "python" ? copy.languagePython : copy.languageJavascript,
    });
  }
  return fmt(copy.whatCall, { target: `${action.method} ${urlHost(action.url)}` });
};

/** Words for what an agent step waits on. */
export const agentWaitLabel = (wait: WorkflowAgentWait, copy: ScheduleViewCopy): string =>
  wait === "online"
    ? copy.waitOnline
    : wait === "permission"
      ? copy.waitPermission
      : copy.waitReply;

/** A run that has not finished yet (the page keeps polling while one is on screen). */
export const isScheduleRunUnfinished = (status: WorkflowRunStatus): boolean =>
  status === "queued" ||
  status === "running" ||
  status === "waiting" ||
  status === "waiting_approval";

/** One run, open on the workflow's Runs tab. */
export const workflowRunHref = (workflowNodeId: string, runId: string): string =>
  `/workflow/${encodeURIComponent(workflowNodeId)}#run-${encodeURIComponent(runId)}`;

// ── The form ────────────────────────────────────────────────────────────────

export type ScheduleActionKind = ScheduleAction["kind"];

/** Everything the form edits, flat, so switching "What" keeps what was typed for each kind. */
export interface ScheduleFormDraft {
  name: string;
  /** `""` is the space root. */
  parentNodeId: string;
  schedule: WorkflowSchedule;
  kind: ScheduleActionKind;
  agent: WorkflowAgentStepFields;
  saveResultOn: boolean;
  saveResult: ScheduleSaveResult;
  code: string;
  runIn: "server" | "sandbox";
  language: "javascript" | "python";
  packages: string;
  secrets: string[];
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  url: string;
  headers: { name: string; value: string }[];
  /** Kept as it was: the form does not edit it, and an update must not drop it. */
  signingSecret: string;
}

export type ScheduleFormProblem =
  | "nameRequired"
  | "agentRequired"
  | "promptRequired"
  | "codeRequired"
  | "urlInvalid"
  | "saveResultIncomplete";

/** The first thing the person still has to fill in, or null when the draft can be saved. */
export const scheduleFormProblem = (draft: ScheduleFormDraft): ScheduleFormProblem | null => {
  if (!draft.name.trim()) return "nameRequired";
  if (draft.kind === "agent") {
    if (!draft.agent.agentSlug.trim()) return "agentRequired";
    if (!draft.agent.prompt.trim()) return "promptRequired";
    if (
      draft.saveResultOn &&
      (!draft.saveResult.baseId || !draft.saveResult.titleField || !draft.saveResult.replyField)
    ) {
      return "saveResultIncomplete";
    }
  }
  if (draft.kind === "function" && !draft.code.trim()) return "codeRequired";
  if (draft.kind === "webhook" && !isHttpUrl(draft.url.trim())) return "urlInvalid";
  return null;
};

/** The one step the draft describes, as `schedules.create` / `schedules.update` take it. */
export const scheduleActionFromDraft = (draft: ScheduleFormDraft): ScheduleAction => {
  if (draft.kind === "agent") {
    return {
      kind: "agent",
      ...draft.agent,
      agentSlug: draft.agent.agentSlug.trim(),
      prompt: draft.agent.prompt.trim(),
      skillFilePath: draft.agent.skillNodeId ? draft.agent.skillFilePath.trim() : "",
    };
  }
  if (draft.kind === "function") {
    return {
      kind: "function",
      code: draft.code,
      runIn: draft.runIn,
      language: draft.runIn === "sandbox" ? draft.language : "javascript",
      packages: draft.runIn === "sandbox" ? draft.packages.trim() : "",
      secrets: draft.secrets,
    };
  }
  return {
    kind: "webhook",
    method: draft.method,
    url: draft.url.trim(),
    // A row left empty in the editor is not a header.
    headers: draft.headers.filter((header) => header.name.trim() || header.value.trim()),
    ...(draft.signingSecret ? { signingSecret: draft.signingSecret } : {}),
  };
};

/** `schedules.create` input. Saving the answer applies to agent schedules only. */
export const createScheduleInputFromDraft = (draft: ScheduleFormDraft): CreateScheduleInput => ({
  name: draft.name.trim(),
  ...(draft.parentNodeId ? { parentNodeId: draft.parentNodeId } : {}),
  schedule: draft.schedule,
  action: scheduleActionFromDraft(draft),
  ...(draft.kind === "agent" && draft.saveResultOn ? { saveResult: draft.saveResult } : {}),
});

/** `schedules.update` input: the whole form, since saving it is one change. */
export const updateScheduleInputFromDraft = (nodeId: string, draft: ScheduleFormDraft) => ({
  nodeId,
  name: draft.name.trim(),
  schedule: draft.schedule,
  action: scheduleActionFromDraft(draft),
  saveResult: draft.kind === "agent" && draft.saveResultOn ? draft.saveResult : null,
});

// ── Agents ──────────────────────────────────────────────────────────────────

/** One choice in the agent picker: something a run can open a conversation with, or why not. */
export interface ScheduleAgentOption {
  slug: string;
  name: string;
  /** The connector it is reached through ("Buda"), when it is one of a connector's agents. */
  connectorName: string | null;
  available: boolean;
  /** Why it cannot be picked, in the catalog's own words. */
  reason: string | null;
  /**
   * Runs on a person's own computer (a local agent, one they connected, or one
   * enrolled through ACP Router), so a run waits for that computer to be online.
   */
  needsComputer: boolean;
}

/**
 * The agent picker's choices: every agent a run can talk to (a connector's
 * connected agents, never the connector itself), then the ones that cannot be
 * used right now with the catalog's reason. Listings for later are left out.
 */
export const scheduleAgentOptions = (
  catalog: readonly AgentCatalogEntryVO[],
): ScheduleAgentOption[] => {
  const needsComputer = (transport: AgentCatalogEntryVO["transport"], catalogSlug: string) =>
    transport === "local-subprocess" ||
    catalogSlug === "acprouter" ||
    catalogSlug.startsWith("computer:");
  const available: ScheduleAgentOption[] = normalizeAgentTargets(catalog).map((target) => ({
    slug: target.slug,
    name: target.name,
    connectorName: target.connectorName ?? null,
    available: true,
    reason: null,
    needsComputer: needsComputer(target.transport, target.catalogSlug),
  }));
  const unavailable: ScheduleAgentOption[] = catalog
    .filter((entry) => !entry.comingSoon && !entry.available)
    .flatMap((entry): ScheduleAgentOption[] => {
      const shared = {
        available: false,
        reason: entry.unavailableReason,
        needsComputer: needsComputer(entry.transport, entry.slug),
      };
      // An offline computer names its agents: each is shown with that reason.
      return entry.connectedAgents.length > 0
        ? entry.connectedAgents.map((agent) => ({
            ...shared,
            slug: agent.slug,
            name: agent.name,
            connectorName: entry.name,
          }))
        : [{ ...shared, slug: entry.slug, name: entry.name, connectorName: null }];
    });
  return [...available, ...unavailable];
};

/**
 * What to call the agent an Agent step asks. Only the owner of a computer can look up the
 * agents on it, so everyone else sees that the step asks an agent, not the computer's id.
 */
export const workflowAgentName = (
  slug: string,
  names: Readonly<Record<string, string>>,
  unnamed: string,
): string => names[slug] ?? (slug && !slug.startsWith("computer:") ? slug : unnamed);

/** Display names by slug for every agent the catalog knows, connected ones included. */
export const agentNamesBySlug = (
  catalog: readonly AgentCatalogEntryVO[],
): Record<string, string> => {
  const names: Record<string, string> = {};
  for (const entry of catalog) {
    names[entry.slug] = entry.name;
    for (const connected of entry.connectedAgents) names[connected.slug] = connected.name;
  }
  return names;
};

/** A blank form: an agent schedule, every day at 09:00 where the person is. */
export const defaultScheduleDraft = (parentNodeId = ""): ScheduleFormDraft => ({
  name: "",
  parentNodeId,
  schedule: WorkflowScheduleSchema.parse({ timezone: localTimeZone() }),
  kind: "agent",
  agent: WorkflowAgentStepFieldsSchema.parse({}),
  saveResultOn: false,
  saveResult: { baseId: "", titleField: "", replyField: "" },
  code: "",
  runIn: "server",
  language: "javascript",
  packages: "",
  secrets: [],
  method: "POST",
  url: "",
  headers: [],
  signingSecret: "",
});

/** The form, filled in from a schedule still in its one-step shape. */
export const scheduleDraftFromVO = (item: ScheduleVO): ScheduleFormDraft => {
  const draft: ScheduleFormDraft = {
    ...defaultScheduleDraft(item.parentNodeId ?? ""),
    name: item.name,
    schedule: item.schedule,
  };
  const action = item.action;
  if (!action) return draft;
  if (action.kind === "agent") {
    const { kind: _kind, ...agent } = action;
    return {
      ...draft,
      kind: "agent",
      agent,
      saveResultOn: item.saveResult !== null,
      saveResult: item.saveResult ?? draft.saveResult,
    };
  }
  if (action.kind === "function") {
    return {
      ...draft,
      kind: "function",
      code: action.code,
      runIn: action.runIn,
      language: action.language,
      packages: action.packages,
      secrets: action.secrets,
    };
  }
  return {
    ...draft,
    kind: "webhook",
    method: action.method,
    url: action.url,
    headers: action.headers,
    signingSecret: action.signingSecret ?? "",
  };
};
