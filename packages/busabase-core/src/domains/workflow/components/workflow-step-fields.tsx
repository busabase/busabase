"use client";

import {
  type WorkflowCodeLanguage,
  type WorkflowHttpMethod,
  WorkflowHttpMethodSchema,
  type WorkflowRunIn,
} from "busabase-contract/domains/rich-node/types";
import { Input } from "kui/input";
import { Textarea } from "kui/textarea";
import { useCoreI18n } from "../../../i18n";

/**
 * Step fields the workflow canvas and the Schedules form both show. The two
 * edit the same steps, so a field that belongs to a step lives here once.
 */

export const WORKFLOW_SELECT_CLASS =
  "h-9 w-full min-w-0 border border-input bg-card px-3 text-foreground text-sm";
export const WORKFLOW_HINT_CLASS = "text-[11px] leading-snug text-muted-foreground/80";

const LABEL_CLASS = "grid gap-1.5 text-muted-foreground text-xs";

interface CodeFieldProps {
  id: string;
  label: string;
  value: string;
  runIn: WorkflowRunIn | undefined;
  language: WorkflowCodeLanguage | undefined;
  /** An example per language; what `input` holds differs by where the step runs from. */
  examples: Record<WorkflowCodeLanguage, string>;
  onChange: (code: string) => void;
}

/** The code of a Function step. */
export function WorkflowCodeField(props: CodeFieldProps) {
  const messages = useCoreI18n().richNodes;
  const inSandbox = props.runIn === "sandbox";
  // Only a sandbox runs Python; the app's own runtime is JavaScript.
  const language = inSandbox && props.language === "python" ? "python" : "javascript";
  return (
    <label className={LABEL_CLASS} htmlFor={props.id}>
      {props.label}
      <Textarea
        className="resize-y font-mono text-[12px]"
        data-workflow-function-code=""
        id={props.id}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={props.examples[language]}
        rows={10}
        spellCheck={false}
        value={props.value}
      />
      <span className={WORKFLOW_HINT_CLASS}>
        {inSandbox ? messages.sandboxCodeHint : messages.functionCodeHint}
      </span>
    </label>
  );
}

interface RequestFieldsProps {
  idPrefix: string;
  urlLabel: string;
  urlPlaceholder: string;
  method: WorkflowHttpMethod;
  url: string;
  onChange: (patch: { method?: WorkflowHttpMethod; url?: string }) => void;
}

/** The method and URL of a Webhook step. The caller lays the two fields out. */
export function WorkflowRequestFields(props: RequestFieldsProps) {
  const messages = useCoreI18n().richNodes;
  return (
    <>
      <label className={LABEL_CLASS} htmlFor={`${props.idPrefix}-method`}>
        {messages.method}
        <select
          className={WORKFLOW_SELECT_CLASS}
          data-workflow-webhook-method=""
          id={`${props.idPrefix}-method`}
          onChange={(event) =>
            props.onChange({ method: WorkflowHttpMethodSchema.parse(event.target.value) })
          }
          value={props.method}
        >
          {WorkflowHttpMethodSchema.options.map((method) => (
            <option key={method} value={method}>
              {method}
            </option>
          ))}
        </select>
      </label>
      <label className={LABEL_CLASS} htmlFor={`${props.idPrefix}-url`}>
        {props.urlLabel}
        <Input
          data-workflow-webhook-url=""
          id={`${props.idPrefix}-url`}
          onChange={(event) => props.onChange({ url: event.target.value })}
          placeholder={props.urlPlaceholder}
          spellCheck={false}
          type="url"
          value={props.url}
        />
      </label>
    </>
  );
}
