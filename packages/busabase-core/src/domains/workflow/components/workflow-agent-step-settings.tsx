"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import {
  WORKFLOW_AGENT_MAX_TIMEOUT_MINUTES,
  type WorkflowAgentStepFields,
} from "busabase-contract/domains/rich-node/types";
import { Input } from "kui/input";
import { Textarea } from "kui/textarea";
import { Laptop } from "lucide-react";
import { useId, useMemo } from "react";
import { Link } from "wouter";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { presentCoreError } from "../../../i18n/localize-error";
import { asNodeDetail } from "../../dashboard/helpers/node-detail";
import { scheduleAgentOptions } from "../utils/schedule-view";
import { WORKFLOW_HINT_CLASS, WORKFLOW_SELECT_CLASS } from "./workflow-step-fields";

interface Props {
  orpc: BusabaseQueryUtils;
  value: WorkflowAgentStepFields;
  onChange: (patch: Partial<WorkflowAgentStepFields>) => void;
}

interface ChoiceProps<T extends string> {
  name: string;
  legend: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  hint?: string;
  marker: string;
}

/** A small set of radio buttons with a legend, the way the step's other choices read. */
function Choice<T extends string>({
  name,
  legend,
  value,
  options,
  onChange,
  hint,
  marker,
}: ChoiceProps<T>) {
  return (
    <fieldset className="grid gap-1.5 text-muted-foreground text-xs" data-workflow-agent={marker}>
      <legend className="mb-1.5">{legend}</legend>
      {options.map((option) => (
        <label className="flex items-center gap-2 text-foreground text-sm" key={option.value}>
          <input
            checked={value === option.value}
            name={name}
            onChange={() => onChange(option.value)}
            type="radio"
            value={option.value}
          />
          {option.label}
        </label>
      ))}
      {hint ? <span className={WORKFLOW_HINT_CLASS}>{hint}</span> : null}
    </fieldset>
  );
}

/**
 * What an Agent step asks, and of whom: the agent, a skill to follow, the
 * prompt, how much it may do in Busabase, and how long a run waits. The same
 * controls build an Agent step on the canvas and an agent schedule in the
 * Schedules form, so both say exactly the same thing.
 */
export function WorkflowAgentStepSettings({ orpc, value, onChange }: Props) {
  const messages = useCoreI18n();
  const copy = messages.schedules;
  const locale = useCoreLocale();
  const id = useId();
  const catalogQuery = useQuery(orpc.agents.catalog.queryOptions());
  const options = useMemo(() => scheduleAgentOptions(catalogQuery.data ?? []), [catalogQuery.data]);
  const selected = options.find((option) => option.slug === value.agentSlug) ?? null;
  const skillsQuery = useQuery(orpc.nodes.list.queryOptions({ input: { types: ["skill"] } }));
  const skills = skillsQuery.data ?? [];
  const skillMissing =
    value.skillNodeId !== "" &&
    skillsQuery.isSuccess &&
    !skills.some((skill) => skill.id === value.skillNodeId);
  const skillQuery = useQuery({
    ...orpc.nodes.get.queryOptions({ input: { nodeId: value.skillNodeId, type: "skill" } }),
    enabled: value.skillNodeId !== "" && !skillMissing,
  });
  const skillFiles = (asNodeDetail(skillQuery.data, "skill")?.files ?? [])
    .map((file) => file.path)
    .filter((path) => path.toLowerCase().endsWith(".md"));

  return (
    <div className="grid gap-3" data-workflow-agent-settings="">
      <label className="grid gap-1.5 text-muted-foreground text-xs" htmlFor={`${id}-agent`}>
        {copy.agent}
        <select
          className={WORKFLOW_SELECT_CLASS}
          data-workflow-agent-slug=""
          id={`${id}-agent`}
          onChange={(event) => onChange({ agentSlug: event.target.value })}
          value={value.agentSlug}
        >
          <option value="">{catalogQuery.isPending ? copy.agentLoading : copy.agentChoose}</option>
          {options.map((option) => (
            // The catalog's reason can be a long setup sentence; it stays a
            // tooltip so the option (and the select's width) stays short.
            <option
              disabled={!option.available}
              key={option.slug}
              title={option.available ? undefined : (option.reason ?? undefined)}
              value={option.slug}
            >
              {option.available
                ? option.connectorName
                  ? `${option.name} · ${option.connectorName}`
                  : option.name
                : fmt(copy.agentUnavailable, {
                    name: option.name,
                    reason: copy.agentUnavailableNoReason,
                  })}
            </option>
          ))}
          {/* A step saved with an agent this space no longer has keeps saying which. */}
          {value.agentSlug && !selected && catalogQuery.isSuccess ? (
            <option value={value.agentSlug}>
              {fmt(copy.agentMissing, { slug: value.agentSlug })}
            </option>
          ) : null}
        </select>
        {catalogQuery.isError ? (
          <span className="text-[11px] text-destructive leading-snug" role="alert">
            {presentCoreError(messages, locale, catalogQuery.error, copy.agentLoadFailed)}
          </span>
        ) : catalogQuery.isSuccess && !options.some((option) => option.available) ? (
          <span className={WORKFLOW_HINT_CLASS} data-workflow-agent-none="">
            {copy.agentNone}{" "}
            <Link className="text-primary hover:underline" href="/agents/new">
              {copy.agentConnect}
            </Link>
          </span>
        ) : null}
        {selected?.needsComputer ? (
          <span
            className="flex items-start gap-1.5 text-[11px] text-foreground leading-snug"
            data-workflow-agent-needs-computer=""
          >
            <Laptop aria-hidden="true" className="mt-0.5 size-3 shrink-0" />
            {copy.agentNeedsComputer}
          </span>
        ) : null}
      </label>

      <label className="grid gap-1.5 text-muted-foreground text-xs" htmlFor={`${id}-skill`}>
        {copy.skill}
        <select
          className={WORKFLOW_SELECT_CLASS}
          data-workflow-agent-skill=""
          id={`${id}-skill`}
          onChange={(event) => onChange({ skillNodeId: event.target.value, skillFilePath: "" })}
          value={value.skillNodeId}
        >
          <option value="">{copy.skillNone}</option>
          {skills.map((skill) => (
            <option key={skill.id} value={skill.id}>
              {skill.name}
            </option>
          ))}
          {skillMissing ? (
            <option value={value.skillNodeId}>
              {fmt(copy.skillMissing, { id: value.skillNodeId })}
            </option>
          ) : null}
        </select>
      </label>
      {value.skillNodeId ? (
        <label className="grid gap-1.5 text-muted-foreground text-xs" htmlFor={`${id}-skill-file`}>
          {copy.skillFile}
          <Input
            data-workflow-agent-skill-file=""
            id={`${id}-skill-file`}
            list={`${id}-skill-files`}
            onChange={(event) => onChange({ skillFilePath: event.target.value })}
            placeholder="SKILL.md"
            spellCheck={false}
            value={value.skillFilePath}
          />
          <datalist id={`${id}-skill-files`}>
            {skillFiles.map((path) => (
              <option key={path} value={path} />
            ))}
          </datalist>
          <span className={WORKFLOW_HINT_CLASS}>{copy.skillFileHint}</span>
        </label>
      ) : null}

      <label className="grid gap-1.5 text-muted-foreground text-xs" htmlFor={`${id}-prompt`}>
        {copy.prompt}
        <Textarea
          className="resize-y"
          data-workflow-agent-prompt=""
          id={`${id}-prompt`}
          maxLength={20_000}
          onChange={(event) => onChange({ prompt: event.target.value })}
          placeholder={copy.promptPlaceholder}
          rows={5}
          value={value.prompt}
        />
      </label>

      <Choice
        hint={copy.accessHint}
        legend={copy.access}
        marker="access"
        name={`${id}-access`}
        onChange={(access) => onChange({ access })}
        options={[
          { value: "read", label: copy.accessRead },
          { value: "changeRequest", label: copy.accessChangeRequest },
        ]}
        value={value.access}
      />

      <label className="grid gap-1.5 text-muted-foreground text-xs" htmlFor={`${id}-timeout`}>
        {copy.timeout}
        <Input
          data-workflow-agent-timeout=""
          id={`${id}-timeout`}
          max={WORKFLOW_AGENT_MAX_TIMEOUT_MINUTES}
          min={1}
          onChange={(event) => {
            const minutes = Math.trunc(Number(event.target.value));
            if (Number.isFinite(minutes) && minutes >= 1) {
              onChange({ timeoutMinutes: Math.min(minutes, WORKFLOW_AGENT_MAX_TIMEOUT_MINUTES) });
            }
          }}
          type="number"
          value={value.timeoutMinutes}
        />
        <span className={WORKFLOW_HINT_CLASS}>
          {fmt(copy.timeoutHint, { max: WORKFLOW_AGENT_MAX_TIMEOUT_MINUTES })}
        </span>
      </label>

      <Choice
        legend={copy.session}
        marker="session"
        name={`${id}-session`}
        onChange={(session) => onChange({ session })}
        options={[
          { value: "new", label: copy.sessionNew },
          { value: "continue", label: copy.sessionContinue },
        ]}
        value={value.session}
      />

      <Choice
        hint={copy.onPermissionHint}
        legend={copy.onPermission}
        marker="on-permission"
        name={`${id}-on-permission`}
        onChange={(onPermission) => onChange({ onPermission })}
        options={[
          { value: "ask", label: copy.onPermissionAsk },
          { value: "decline", label: copy.onPermissionDecline },
        ]}
        value={value.onPermission}
      />

      <label className="flex items-start gap-2 text-foreground text-sm">
        <input
          checked={value.keepInternal}
          className="mt-1"
          data-workflow-agent-keep-internal=""
          onChange={(event) => onChange({ keepInternal: event.target.checked })}
          type="checkbox"
        />
        {copy.keepInternal}
      </label>
    </div>
  );
}
