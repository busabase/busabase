/**
 * Agent Prompts for the pages of a space that are not one node: the home page, the inbox, the
 * tasks, the activity log and so on. A node's own prompts are in `helpers/node-agent-prompts.ts`.
 *
 * Keyed by the page's row in `agent-addresses.ts`. A page there without prompts here fails
 * `page-prompts.test.ts`, so a new page cannot ship without them. The `settings-*` entries are
 * tabs of the settings window, which has no address of its own.
 *
 * Each prompt is a request a person would really make on that page. What the agent has to know
 * (how to connect, what to read first, where to stop) is behind the address the prompt carries, so
 * nothing here repeats it.
 *
 * Pure data, no React: the phone app builds its list from the same files.
 */
export const PAGE_PROMPTS = {
  home: { needsMe: "read-only", catchUp: "read-only", tour: "read-only", save: "change" },
  inbox: { sort: "read-only", explain: "read-only", oneByOne: "change", broken: "read-only" },
  "change-requests": {
    sort: "read-only",
    together: "change",
    stuck: "read-only",
    recent: "read-only",
  },
  comments: { answer: "change", open: "read-only", decided: "read-only", close: "change" },
  "change-request": {
    explain: "read-only",
    check: "read-only",
    revise: "change",
    question: "change",
  },
  tasks: { week: "read-only", ask: "change", chase: "change", take: "change" },
  task: { explain: "read-only", prepare: "change", reply: "change", check: "read-only" },
  "task-group": { status: "read-only", remind: "change" },
  person: { busy: "read-only", ask: "change" },
  "personal-tasks": { add: "change", week: "read-only", tidy: "change" },
  assets: { find: "read-only", unused: "read-only" },
  asset: { read: "read-only", where: "read-only", records: "change" },
  agents: { choose: "read-only", ask: "change" },
  agent: { use: "read-only", ask: "change" },
  templates: { choose: "read-only", install: "change" },
  template: { explain: "read-only", install: "change" },
  search: { answer: "read-only", collect: "read-only" },
  playbooks: { list: "read-only", make: "change", review: "read-only" },
  activity: { summary: "read-only", agents: "read-only", undo: "change" },
  schedules: { explain: "read-only", create: "change", fix: "change" },
  archived: { restore: "change", review: "read-only" },
  graph: { explain: "read-only", loose: "read-only" },
  apps: { list: "read-only", build: "change" },
  "embed-links": { review: "read-only", create: "change", revoke: "change" },
  shared: { review: "read-only", close: "change" },
  insights: { explain: "read-only" },
  spaces: { waiting: "read-only", create: "change" },
  "settings-space-instructions": { write: "change", check: "read-only" },
  "settings-space-integrations": { connect: "change", use: "read-only" },
  "settings-webhooks": { create: "change", check: "read-only" },
  "settings-people": { invite: "change", pending: "read-only" },
  "settings-permissions": { review: "read-only", change: "change" },
  "settings-billing": { explain: "read-only" },
} as const satisfies Record<string, Record<string, "read-only" | "change">>;

type Pages = typeof PAGE_PROMPTS;
export type PromptPage = keyof Pages;

/** Pages called by the name the sidebar gives them. */
export type NamedPage =
  | "home"
  | "inbox"
  | "change-requests"
  | "comments"
  | "tasks"
  | "assets"
  | "agents"
  | "templates"
  | "search"
  | "playbooks"
  | "activity"
  | "schedules"
  | "archived"
  | "graph"
  | "apps"
  | "embed-links"
  | "shared";

/** Everything else: one thing, or a page whose name would not say enough. */
export type OtherPage = Exclude<PromptPage, NamedPage>;

export interface PagePromptCopy {
  /** Under the dialog's heading: what copying one of these does. */
  intro: string;
  /** The sentence before the address. `{what}` is one of the phrases below. */
  lead: string;
  /** `{page}` is the page's name in the sidebar. */
  page: string;
  things: Record<OtherPage, string>;
  /** The same thing by its title, for the ones that have one. */
  titled: Record<"change-request" | "task" | "asset" | "person", string>;
  /** What the list shows, and the request itself. */
  prompts: {
    [Page in PromptPage]: { [Key in keyof Pages[Page]]: readonly [label: string, task: string] };
  };
}

export const isPromptPage = (page: string): page is PromptPage => Object.hasOwn(PAGE_PROMPTS, page);
