"use client";

import { Button } from "kui/button";
import { Dialog, DialogHeader, DialogTitle } from "kui/dialog";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "kui/sidebar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "kui/tabs";
import { Check, Copy, ExternalLink, Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import {
  type CoreI18nMessages,
  type CoreLocale,
  fmt,
  useCoreLocale,
  useCoreMessages,
} from "../../../i18n";
import { isCoreLocale } from "../../../i18n/locales";
import {
  AGENT_BRAND_LINKS,
  createMcpAgentGuides,
  createMcpEndpoint,
  defaultMcpModeFor,
  getConnectAgentUrl,
  getDefaultCloudMcpBaseUrl,
  isSameMcpOrigin,
  isValidMcpBaseUrl,
  isWebChatReachable,
  LOCAL_MCP_BASE_URL,
  type McpAgentKind,
  type McpConnectionMode,
  type McpGuideEdition,
  normalizeMcpBaseUrl,
} from "./agent-mcp-guides";
import { DialogContent } from "./localized-dialog-content";
import "./agent-connect-cue.css";

interface BusabaseAgentSkillButtonProps {
  /**
   * SSR fallback origin used before the component mounts and reads
   * `window.location.origin`. Pass each host's dev port so the very first paint
   * matches (open-source defaults to 15419, cloud to 3060).
   */
  defaultOrigin?: string;
  /** Stable prompt host; undefined preserves the browser host, null disables skill prompts. */
  promptOrigin?: string | null;
  /** Selects Cloud OAuth guidance or Desktop's local no-auth guidance. */
  edition?: McpGuideEdition;
  /** Current UI language — localizes the pasted prompt. Unknown values fall back to English. */
  lang?: string;
  /**
   * Cloud only: currently selected Busabase space. When present, the copied
   * prompt and setup URL tell the agent to use this exact space for
   * `x-busabase-space` instead of discovering/guessing a default.
   */
  targetSpaceId?: string;
  /** Host-owned plugin destinations, shared with its public navigation. */
  pluginItems?: readonly AgentIntegrationPluginItem[];
  /**
   * Host-supplied "this user has not connected an agent yet". Adds a small
   * pulsing dot (static under reduced motion) and a hint tooltip, so the
   * button stays findable once the empty-workspace card is gone.
   */
  attention?: boolean;
  /** Fired when the dialog is opened from this button. */
  onOpen?: () => void;
}

/**
 * What a host with members (Cloud) adds to the dialog. Desktop and the open-source
 * build have no members or invitations, so they pass nothing and the dialog stays the
 * single "connect my own agent" view it always was.
 */
export interface AgentConnectSpaceProps {
  /**
   * The name agents reach this space by (`chayan` → `/chayan`). `null`: the host knows
   * the space has none yet; `undefined`: the host has no such concept (no notice shown).
   */
  spaceAgentName?: string | null;
  /** The viewer may name the space (owner/admin): the "no name yet" notice links to the invite tab. */
  canNameSpace?: boolean;
  /** Content of the "Invite teammates" tab. Omit and the dialog has no tabs. */
  inviteTeammates?: ReactNode;
}

export interface AgentIntegrationPluginItem {
  title: string;
  description: string;
  href: string;
  icon: string;
}

export function AgentIntegrationPluginCards({
  items,
}: {
  items: readonly AgentIntegrationPluginItem[];
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {items.map((item) => (
        <a
          className="group flex min-h-24 items-center gap-3 rounded-md border bg-card p-4 transition-colors hover:bg-muted/60"
          href={item.href}
          key={item.href}
          rel="noopener noreferrer"
          target="_blank"
        >
          <span className="flex size-11 shrink-0 items-center justify-center rounded-md border bg-background">
            <img alt="" className="size-7 object-contain" height={28} src={item.icon} width={28} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
              {item.title}
              <ExternalLink
                aria-hidden="true"
                className="size-3.5 text-muted-foreground transition-colors group-hover:text-foreground"
              />
            </span>
            <span className="mt-1 block text-xs leading-5 text-muted-foreground">
              {item.description}
            </span>
          </span>
        </a>
      ))}
    </div>
  );
}

export interface AgentIntegrationContentProps {
  defaultOrigin?: string;
  promptOrigin?: string | null;
  /**
   * Which edition to record as the onboarding preference. Both editions are explicit in the URL;
   * an unconfirmed discovery link still asks the user to choose inside the agent conversation.
   */
  edition?: McpGuideEdition;
  /**
   * Skip the edition dispatcher for authoritative Dashboard/local-app entry points. Homepage
   * discovery links leave this false so their edition toggle remains only a preference.
   */
  editionConfirmed?: boolean;
  /**
   * Current UI language — localizes the pasted prompt (and its framing copy) and tells
   * the agent which language to reply in. Unknown values fall back to English.
   */
  lang?: string;
  /** Cloud only: currently selected Busabase space id. */
  targetSpaceId?: string;
  /** Host-owned plugin destinations, shared with its public navigation. */
  pluginItems?: readonly AgentIntegrationPluginItem[];
  /**
   * Opens the host's "New item" modal. Every tab here ends in "paste this into
   * your agent", which is a dead end for someone who has not set one up yet —
   * this is the way back to a path they can finish today. Omitted on the public
   * landing page, which has no workspace to create anything in.
   */
  onCreateNode?: () => void;
}

interface AgentIntegrationDialogProps extends AgentIntegrationContentProps, AgentConnectSpaceProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type AgentConnectTab = "myself" | "invite";

/** An explicit `lang` prop wins; otherwise the surrounding `CoreI18nProvider`'s locale. */
const useLangMessages = (lang: string | undefined): CoreI18nMessages => {
  const contextLocale = useCoreLocale();
  return useCoreMessages(isCoreLocale(lang) ? lang : contextLocale);
};

export function createSetupSkillUrl(
  origin: string,
  edition: McpGuideEdition,
  editionConfirmed = false,
  targetSpaceId?: string,
): string {
  const url = new URL("/SETUP_SKILL.md", origin);
  url.searchParams.set("edition", edition);
  if (editionConfirmed) {
    url.searchParams.set("editionConfirmed", "1");
  }
  if (edition === "cloud" && targetSpaceId) {
    url.searchParams.set("space", targetSpaceId);
  }
  return url.toString();
}

/** Shared Agent Integration UI without modal chrome, for dialogs and inline surfaces. */
export function AgentIntegrationContent({
  defaultOrigin = "http://localhost:15419",
  promptOrigin,
  edition = "desktop",
  editionConfirmed = false,
  lang,
  targetSpaceId,
  pluginItems = [],
  onCreateNode,
}: AgentIntegrationContentProps) {
  const messages = useLangMessages(lang);
  const [origin, setOrigin] = useState(defaultOrigin);
  const [copied, setCopied] = useState<string | null>(null);
  // Controlled so the chat-app panel can hand the user straight to the connector
  // instead of telling them to go find another tab themselves.
  const [transportTab, setTransportTab] = useState("skills");
  const [skillAudience, setSkillAudience] = useState<McpAgentKind>("shell");
  const [mcpMode, setMcpMode] = useState<McpConnectionMode>(defaultMcpModeFor(edition));
  // The homepage keeps one dialog mounted while its edition toggle flips underneath
  // it, so re-derive the endpoint when the edition changes instead of stranding a
  // Cloud visitor on localhost (or a Desktop one on the hosted URL).
  const [editionAtMcpDefault, setEditionAtMcpDefault] = useState(edition);
  if (editionAtMcpDefault !== edition) {
    setEditionAtMcpDefault(edition);
    setMcpMode(defaultMcpModeFor(edition));
  }
  const [mcpBaseUrls, setMcpBaseUrls] = useState<Record<McpConnectionMode, string>>({
    local: LOCAL_MCP_BASE_URL,
    cloud: getDefaultCloudMcpBaseUrl(defaultOrigin),
  });

  useEffect(() => {
    const browserOrigin = window.location.origin;
    setOrigin(browserOrigin);
    setMcpBaseUrls((current) => ({
      ...current,
      cloud: getDefaultCloudMcpBaseUrl(browserOrigin),
    }));
  }, []);

  const skillUrl = useMemo(
    () =>
      promptOrigin === null
        ? ""
        : createSetupSkillUrl(promptOrigin ?? origin, edition, editionConfirmed, targetSpaceId),
    [edition, editionConfirmed, origin, promptOrigin, targetSpaceId],
  );
  const webChatReachable = isWebChatReachable(edition);
  const mcpBaseUrl = mcpBaseUrls[mcpMode];
  const mcpBaseUrlFallback =
    mcpMode === "local" ? LOCAL_MCP_BASE_URL : getDefaultCloudMcpBaseUrl(origin);
  const mcpBaseUrlIsValid = isValidMcpBaseUrl(mcpBaseUrl);
  const mcpUrl = mcpBaseUrlIsValid
    ? createMcpEndpoint(mcpBaseUrl, mcpBaseUrlFallback)
    : "<BASE_URL>/api/mcp";
  const guideTargetSpaceId =
    mcpMode === "cloud" && edition === "cloud" && isSameMcpOrigin(mcpBaseUrl, origin)
      ? targetSpaceId
      : undefined;
  const openApiJsonUrl = `${origin}/api/v1/openapi.json`;
  const openApiDocUrl = `${origin}/api/v1/doc`;

  const agentSkillPrompt = useMemo(
    () => createAgentSkillPrompt(skillUrl, lang, targetSpaceId),
    [skillUrl, lang, targetSpaceId],
  );
  const mcpAgentGuides = useMemo(
    () => createMcpAgentGuides({ mode: mcpMode, lang, mcpUrl, targetSpaceId: guideTargetSpaceId }),
    [guideTargetSpaceId, lang, mcpMode, mcpUrl],
  );

  const selectMcpMode = (mode: McpConnectionMode) => {
    setCopied(null);
    setMcpMode(mode);
  };

  const updateMcpBaseUrl = (value: string) => {
    setMcpBaseUrls((current) => ({ ...current, [mcpMode]: value }));
  };

  const normalizeActiveMcpBaseUrl = () => {
    const normalized = normalizeMcpBaseUrl(mcpBaseUrl, "");
    if (!normalized) return;
    const fallback = mcpMode === "local" ? LOCAL_MCP_BASE_URL : getDefaultCloudMcpBaseUrl(origin);
    updateMcpBaseUrl(normalizeMcpBaseUrl(normalized, fallback));
  };

  const copy = async (text: string, key: string) => {
    setCopied(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
    } catch {
      setCopied("error");
    }
    window.setTimeout(() => setCopied(null), 1800);
  };

  return (
    <Tabs
      value={transportTab}
      onValueChange={setTransportTab}
      className="flex min-h-0 flex-1 flex-col gap-3"
    >
      <TabsList className="w-full shrink-0">
        <TabsTrigger value="skills" className="flex-1">
          {messages.integration.agentSkills}
        </TabsTrigger>
        {pluginItems.length > 0 ? (
          <TabsTrigger value="plugin" className="flex-1">
            {messages.integration.plugin}
          </TabsTrigger>
        ) : null}
        <TabsTrigger value="mcp" className="flex-1">
          MCP
        </TabsTrigger>
        <TabsTrigger value="openapi" className="flex-1">
          {messages.integration.openapi}
        </TabsTrigger>
      </TabsList>

      {/* ── Agent Skills tab ──────────────────────────────────────── */}
      <TabsContent value="skills" className="mt-0 min-h-0 overflow-y-auto pr-1">
        <div className="grid gap-3">
          {/* Ask before handing anything over. The prompt below only works in an agent
                  that can run shell commands, so serving it unconditionally is how a
                  chat-app user ends up with an agent that claims to have run curl. */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {messages.integration.audienceQuestion}
            </span>
            <div className="inline-flex overflow-hidden rounded-md border">
              {(
                [
                  { kind: "shell", label: messages.integration.audienceShell },
                  { kind: "web-chat", label: messages.integration.audienceWebChat },
                ] satisfies { kind: McpAgentKind; label: string }[]
              ).map((option) => (
                <button
                  aria-pressed={skillAudience === option.kind}
                  className={`h-8 px-3 text-xs font-medium ${
                    skillAudience === option.kind
                      ? "bg-primary text-primary-foreground"
                      : "bg-background text-muted-foreground hover:bg-muted"
                  }`}
                  key={option.kind}
                  onClick={() => setSkillAudience(option.kind)}
                  type="button"
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="text-foreground/70">{messages.integration.worksWith}</span>
            {AGENT_BRAND_LINKS.filter((agent) => agent.kind === skillAudience).map((agent) => (
              <a
                aria-label={fmt(messages.integration.openAgentWebsite, { agent: agent.name })}
                key={agent.name}
                className="underline decoration-dotted underline-offset-2 hover:text-foreground"
                href={agent.url}
                rel="noreferrer"
                target="_blank"
              >
                {agent.name}
              </a>
            ))}
          </div>
          {skillAudience === "shell" && promptOrigin === null ? (
            <p role="alert" className="text-sm text-muted-foreground">
              {messages.install.installUnavailable}
            </p>
          ) : skillAudience === "shell" ? (
            <>
              <p className="text-sm text-muted-foreground">{messages.integration.skillIntro}</p>
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <a
                  aria-label={messages.integration.openSetupSkill}
                  className="inline-flex items-center gap-1 rounded-md border px-2 py-1 hover:bg-muted"
                  href={skillUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  <ExternalLink size={13} />
                  {skillUrl}
                </a>
              </div>
              <textarea
                aria-label={messages.integration.promptLabel}
                className="min-h-[140px] resize-none rounded-md border bg-muted/30 p-3 font-mono text-xs leading-relaxed text-foreground outline-none"
                readOnly
                value={agentSkillPrompt}
              />
              <div className="flex justify-end">
                <Button onClick={() => copy(agentSkillPrompt, "prompt")} size="sm" type="button">
                  {copied === "prompt" ? <Check size={16} /> : <Copy size={16} />}
                  {copied === "prompt"
                    ? messages.integration.copied
                    : messages.integration.copyPrompt}
                </Button>
              </div>
            </>
          ) : (
            <div className="grid gap-3 rounded-md border border-dashed p-4">
              {/* Sending a Desktop user to the connector would hand them the
                      localhost URL that tab shows, which a hosted chat product can
                      never resolve. Say why instead of offering a dead end. */}
              <p className="text-sm font-medium text-foreground">
                {webChatReachable
                  ? messages.integration.webChatTitle
                  : messages.integration.webChatDesktopTitle}
              </p>
              <p className="text-sm text-muted-foreground">
                {webChatReachable
                  ? messages.integration.webChatBody
                  : messages.integration.webChatDesktopBody}
              </p>
              {webChatReachable ? (
                <div>
                  <button
                    className="inline-flex h-9 items-center gap-2 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90"
                    onClick={() => {
                      selectMcpMode("cloud");
                      setTransportTab("mcp");
                    }}
                    type="button"
                  >
                    {messages.integration.webChatGoToMcp}
                  </button>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </TabsContent>

      {pluginItems.length > 0 ? (
        <TabsContent value="plugin" className="mt-0 min-h-0 overflow-y-auto pr-1">
          <div className="grid gap-3">
            <p className="text-sm text-muted-foreground">{messages.integration.pluginIntro}</p>
            <AgentIntegrationPluginCards items={pluginItems} />
          </div>
        </TabsContent>
      ) : null}

      {/* ── MCP tab ───────────────────────────────────────────────── */}
      <TabsContent value="mcp" className="mt-0 min-h-0 overflow-y-auto pr-1">
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">{messages.integration.mcpIntro}</p>
          <div className="grid items-end gap-3 sm:grid-cols-[auto_minmax(0,1fr)]">
            <div className="grid gap-1">
              <span className="text-xs font-medium text-foreground">
                {messages.integration.mcpConnectionMode}
              </span>
              <div
                aria-label={messages.integration.mcpConnectionMode}
                className="inline-flex h-9 overflow-hidden rounded-md border bg-muted/30"
                role="group"
              >
                {(
                  [
                    { mode: "local", label: messages.integration.local },
                    { mode: "cloud", label: messages.integration.cloud },
                  ] satisfies { mode: McpConnectionMode; label: string }[]
                ).map((option) => (
                  <button
                    aria-pressed={mcpMode === option.mode}
                    className={`min-w-20 px-3 text-xs font-medium ${
                      mcpMode === option.mode
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:bg-muted"
                    }`}
                    key={option.mode}
                    onClick={() => selectMcpMode(option.mode)}
                    type="button"
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <label className="grid min-w-0 gap-1">
              <span className="text-xs font-medium text-foreground">
                {messages.integration.baseUrl}
              </span>
              <input
                aria-label={messages.integration.baseUrl}
                aria-invalid={!mcpBaseUrlIsValid}
                aria-describedby={
                  mcpBaseUrlIsValid ? undefined : "agent-integration-mcp-base-url-error"
                }
                className="h-9 min-w-0 rounded-md border bg-card px-3 font-mono text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onBlur={normalizeActiveMcpBaseUrl}
                onChange={(event) => updateMcpBaseUrl(event.target.value)}
                spellCheck={false}
                type="url"
                value={mcpBaseUrl}
              />
              {!mcpBaseUrlIsValid ? (
                <span
                  className="text-xs text-destructive"
                  id="agent-integration-mcp-base-url-error"
                  role="alert"
                >
                  {messages.integration.invalidBaseUrl}
                </span>
              ) : null}
            </label>
          </div>
          <div className="grid gap-1">
            <span className="text-xs font-medium text-foreground">
              {messages.integration.streamableHttp}
            </span>
            <div className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
              <code className="flex-1 truncate font-mono text-xs text-foreground">{mcpUrl}</code>
              <button
                className="shrink-0 rounded p-1 hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!mcpBaseUrlIsValid}
                onClick={() => copy(mcpUrl, "mcp-http")}
                type="button"
                aria-label={messages.integration.copyUrl}
              >
                {copied === "mcp-http" ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {mcpMode === "local"
              ? messages.integration.mcpLocalHint
              : messages.integration.mcpCloudHint}
          </p>

          <Tabs defaultValue="codex" className="grid min-h-0 gap-3">
            <div className="w-full overflow-x-auto pb-1">
              <TabsList
                aria-label={messages.integration.chooseAgent}
                className="h-10 min-w-max justify-start"
              >
                {mcpAgentGuides.map((guide) => (
                  <TabsTrigger className="shrink-0" key={guide.id} value={guide.id}>
                    {guide.name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>

            {mcpAgentGuides.map((guide) => {
              const copyKey = `mcp-setup-${guide.id}`;
              return (
                <TabsContent className="mt-0 grid gap-3" key={guide.id} value={guide.id}>
                  <section className="grid gap-2" aria-labelledby={`${guide.id}-setup-title`}>
                    <div className="flex items-center justify-between gap-2">
                      <h3
                        className="text-xs font-medium text-foreground"
                        id={`${guide.id}-setup-title`}
                      >
                        {messages.integration.quickSetup}
                      </h3>
                      <button
                        aria-label={`${messages.integration.copySetup}: ${guide.name}`}
                        className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border bg-card px-2 text-xs font-medium hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                        disabled={!mcpBaseUrlIsValid}
                        onClick={() => copy(guide.setup, copyKey)}
                        type="button"
                      >
                        {copied === copyKey ? <Check size={13} /> : <Copy size={13} />}
                        {copied === copyKey
                          ? messages.integration.copied
                          : messages.integration.copySetup}
                      </button>
                    </div>
                    <pre
                      className="max-h-44 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/30 p-3 font-mono text-xs leading-relaxed text-foreground"
                      data-format={guide.format}
                    >
                      {guide.setup}
                    </pre>
                  </section>

                  <div className="grid gap-3 border-t pt-3 sm:grid-cols-2">
                    <section className="grid content-start gap-1">
                      <h3 className="text-xs font-medium text-foreground">
                        {messages.integration.connect}
                      </h3>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {guide.connection}
                      </p>
                    </section>
                    <section className="grid content-start gap-1">
                      <h3 className="text-xs font-medium text-foreground">
                        {messages.integration.verify}
                      </h3>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {guide.verification}
                      </p>
                    </section>
                  </div>

                  <a
                    aria-label={`${guide.name}: ${messages.integration.openFullGuide}`}
                    className="inline-flex w-fit items-center gap-1 text-xs text-primary hover:underline"
                    href={getConnectAgentUrl(guide.connectAgentSlug, lang)}
                    rel="noreferrer"
                    target="_blank"
                  >
                    <ExternalLink size={13} />
                    {guide.name}: {messages.integration.openFullGuide}
                  </a>
                </TabsContent>
              );
            })}
          </Tabs>
        </div>
      </TabsContent>

      {/* ── OpenAPI tab ───────────────────────────────────────────── */}
      <TabsContent value="openapi" className="mt-0 min-h-0 overflow-y-auto pr-1">
        <div className="grid gap-3">
          <p className="text-sm text-muted-foreground">{messages.integration.openapiIntro}</p>
          <div className="grid gap-2">
            <a
              className="flex items-center justify-between rounded-md border px-3 py-2.5 text-sm hover:bg-muted"
              href={openApiDocUrl}
              rel="noreferrer"
              target="_blank"
            >
              <div className="grid gap-0.5">
                <span className="font-medium">{messages.integration.interactiveDocs}</span>
                <span className="font-mono text-xs text-muted-foreground">{openApiDocUrl}</span>
              </div>
              <ExternalLink size={15} className="shrink-0 text-muted-foreground" />
            </a>
            <div className="flex items-center gap-2 rounded-md border px-3 py-2.5">
              <div className="grid flex-1 gap-0.5">
                <span className="text-sm font-medium">{messages.integration.openapiJsonSpec}</span>
                <span className="font-mono text-xs text-muted-foreground">{openApiJsonUrl}</span>
              </div>
              <div className="flex shrink-0 gap-1">
                <a
                  className="inline-flex h-8 items-center gap-1 rounded-md border px-2 text-xs hover:bg-muted"
                  href={openApiJsonUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  <ExternalLink size={13} />
                  {messages.common.open}
                </a>
                <button
                  className="inline-flex h-8 items-center gap-1 rounded-md border px-2 text-xs hover:bg-muted"
                  onClick={() => copy(openApiJsonUrl, "openapi-url")}
                  type="button"
                >
                  {copied === "openapi-url" ? <Check size={13} /> : <Copy size={13} />}
                  {messages.integration.copyUrl}
                </button>
              </div>
            </div>
          </div>
        </div>
      </TabsContent>
      {copied === "error" ? (
        <p className="text-destructive text-xs" role="alert">
          {messages.integration.copyFailed}
        </p>
      ) : null}
      {/* Outside every TabsContent on purpose: whichever transport the user was
          reading, the answer to "I don't have an agent yet" is the same one. */}
      {onCreateNode ? (
        <button
          className="shrink-0 self-start text-muted-foreground text-xs underline underline-offset-4 transition hover:text-foreground"
          onClick={onCreateNode}
          type="button"
        >
          {messages.integration.createManually}
        </button>
      ) : null}
    </Tabs>
  );
}

/**
 * Standalone integration dialog shared by the sidebar button and landing page hero.
 * Hosts may add a Plugin tab by providing their public plugin catalog.
 */
export function AgentIntegrationDialog({
  open,
  onOpenChange,
  spaceAgentName,
  canNameSpace = false,
  inviteTeammates,
  ...contentProps
}: AgentIntegrationDialogProps) {
  const messages = useLangMessages(contentProps.lang);
  const [tab, setTab] = useState<AgentConnectTab>("myself");
  // Each opening starts on "Me", not wherever it was left.
  const [openedWith, setOpenedWith] = useState(open);
  if (openedWith !== open) {
    setOpenedWith(open);
    if (open) setTab("myself");
  }

  const myself = (
    <>
      <SpaceAgentNameNotice
        canNameSpace={canNameSpace && Boolean(inviteTeammates)}
        messages={messages}
        name={spaceAgentName}
        onGoName={() => setTab("invite")}
      />
      <AgentIntegrationContent {...contentProps} />
    </>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-4 overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{messages.integration.title}</DialogTitle>
        </DialogHeader>
        {inviteTeammates ? (
          <Tabs
            className="flex min-h-0 flex-1 flex-col gap-3"
            onValueChange={(value) => setTab(value as AgentConnectTab)}
            value={tab}
          >
            <TabsList className="grid w-full shrink-0 grid-cols-2">
              <TabsTrigger data-testid="agent-connect-tab-myself" value="myself">
                {messages.integration.tabMyself}
              </TabsTrigger>
              <TabsTrigger data-testid="agent-connect-tab-invite" value="invite">
                {messages.integration.tabInvite}
              </TabsTrigger>
            </TabsList>
            <TabsContent
              className="mt-0 flex min-h-0 flex-1 flex-col gap-3 data-[state=inactive]:hidden"
              value="myself"
            >
              {myself}
            </TabsContent>
            <TabsContent className="mt-0 min-h-0 overflow-y-auto pr-1" value="invite">
              {inviteTeammates}
            </TabsContent>
          </Tabs>
        ) : (
          myself
        )}
      </DialogContent>
    </Dialog>
  );
}

/** "Type /chayan" once the space has a name; who can give it one while it has none. */
function SpaceAgentNameNotice({
  name,
  canNameSpace,
  messages,
  onGoName,
}: {
  name: string | null | undefined;
  canNameSpace: boolean;
  messages: CoreI18nMessages;
  onGoName: () => void;
}) {
  if (name === undefined) return null;
  if (name) {
    return (
      <p
        className="shrink-0 rounded-md border bg-muted/40 px-3 py-2 text-sm"
        data-testid="agent-connect-space-name"
      >
        {fmt(messages.integration.spaceNameReady, { name })}
      </p>
    );
  }
  return (
    <div
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2 text-muted-foreground text-sm"
      data-testid="agent-connect-space-name-missing"
    >
      <span>
        {canNameSpace
          ? messages.integration.spaceNameMissingAdmin
          : messages.integration.spaceNameMissing}
      </span>
      {canNameSpace ? (
        <Button onClick={onGoName} size="sm" type="button" variant="outline">
          {messages.integration.spaceNameGoName}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Sidebar footer button + integration panel shared by every Busabase host.
 * Opens the shared Agent Integration dialog.
 */
export function BusabaseAgentSkillButton({
  defaultOrigin = "http://localhost:15419",
  promptOrigin,
  edition = "desktop",
  lang,
  targetSpaceId,
  pluginItems,
  attention = false,
  onOpen,
  spaceAgentName,
  canNameSpace,
  inviteTeammates,
}: BusabaseAgentSkillButtonProps & AgentConnectSpaceProps = {}) {
  const messages = useLangMessages(lang);
  const [open, setOpen] = useState(false);
  const label = attention
    ? messages.integration.agentSkillsCueLabel
    : messages.integration.connectAgents;

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            className="mx-2 w-[calc(100%-1rem)]"
            aria-label={attention ? label : undefined}
            onClick={() => {
              onOpen?.();
              setOpen(true);
            }}
            tooltip={label}
          >
            <span className="relative inline-flex shrink-0">
              <Sparkles className="size-4" />
              {attention ? (
                // Violet dot with an expanding ripple (agent-connect-cue.css);
                // a solid dot with a card-coloured ring under reduced motion.
                <span aria-hidden="true" className="-top-1 -right-1 absolute flex size-2.5">
                  <span
                    className="absolute inline-flex size-full rounded-full bg-ai"
                    data-agent-cue="dot"
                  />
                  <span className="relative inline-flex size-2.5 rounded-full bg-ai ring-2 ring-sidebar" />
                </span>
              ) : null}
            </span>
            <span>{messages.integration.connectAgents}</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
      <AgentIntegrationDialog
        open={open}
        onOpenChange={setOpen}
        defaultOrigin={defaultOrigin}
        promptOrigin={promptOrigin}
        edition={edition}
        editionConfirmed
        lang={lang}
        targetSpaceId={targetSpaceId}
        pluginItems={pluginItems}
        spaceAgentName={spaceAgentName}
        canNameSpace={canNameSpace}
        inviteTeammates={inviteTeammates}
      />
    </>
  );
}

/**
 * The short, human-readable prompt the user pastes into their agent. Deliberately thin:
 * it points at SKILL.md (the single source of truth for ALL behavior), keeps the one
 * safety rule visible, and sets the agent's reply language.
 *
 * That safety rule is "don't pick a merge policy", NOT "never merge". Busabase is
 * permission-aware (see `contract/auto-merge.ts`): omitting `autoMerge` merges when
 * the actor has write access and queues for review otherwise. The old wording
 * ("never merge a ChangeRequest without my approval") had to carve out an exception
 * for onboarding's own sample initialization — a sign the blanket ban was wrong
 * rather than that onboarding was special. Both are gone. Everything about HOW to
 * onboard — the welcome, what-it-is, and "ask what to manage first" — lives in SKILL.md.
 */
const PROMPT_TARGET_LINE: Record<CoreLocale, (spaceId: string) => string> = {
  en: (id) =>
    `\nTarget the currently selected Busabase space: ${id}. Use this exact ID for BUSABASE_SPACE_ID / x-busabase-space unless I explicitly choose another space.\n`,
  "zh-CN": (id) =>
    `\n当前选中的 Busabase 空间是：${id}。除非我明确选择其他空间，否则请用这个 ID 作为 BUSABASE_SPACE_ID / x-busabase-space。\n`,
  "zh-TW": (id) =>
    `\n目前選取的 Busabase 空間是：${id}。除非我明確選擇其他空間，否則請用這個 ID 作為 BUSABASE_SPACE_ID / x-busabase-space。\n`,
  ja: (id) =>
    `\n現在選択されている Busabase スペース: ${id}。私が明示的に別のスペースを選ばない限り、この ID を BUSABASE_SPACE_ID / x-busabase-space に使ってください。\n`,
  ko: (id) =>
    `\n현재 선택된 Busabase 스페이스는 ${id}입니다. 제가 명시적으로 다른 스페이스를 선택하지 않는 한 이 ID를 BUSABASE_SPACE_ID / x-busabase-space에 사용하세요.\n`,
  es: (id) =>
    `\nUsa el espacio de Busabase seleccionado actualmente: ${id}. Usa exactamente este ID para BUSABASE_SPACE_ID / x-busabase-space, salvo que yo elija otro espacio de forma explícita.\n`,
  pt: (id) =>
    `\nUse o espaço do Busabase selecionado no momento: ${id}. Use exatamente este ID para BUSABASE_SPACE_ID / x-busabase-space, a menos que eu escolha explicitamente outro espaço.\n`,
  vi: (id) =>
    `\nHãy dùng không gian Busabase đang được chọn: ${id}. Dùng đúng ID này cho BUSABASE_SPACE_ID / x-busabase-space, trừ khi tôi chủ động chọn không gian khác.\n`,
  fr: (id) =>
    `\nCiblez l'espace Busabase actuellement sélectionné : ${id}. Utilisez exactement cet ID pour BUSABASE_SPACE_ID / x-busabase-space, sauf si je choisis explicitement un autre espace.\n`,
  de: (id) =>
    `\nVerwenden Sie den aktuell ausgewählten Busabase-Space: ${id}. Nutzen Sie genau diese ID für BUSABASE_SPACE_ID / x-busabase-space, es sei denn, ich wähle ausdrücklich einen anderen Space.\n`,
};

/** `intro` ends with the colon that introduces the skill URL; `body` is everything after it. */
const PROMPT_COPY: Record<CoreLocale, { intro: string; body: string }> = {
  en: {
    intro: "Read and follow the Busabase Agent Skill — it is the single source of truth:",
    body: "Follow its onboarding to set me up. Don't choose a merge policy yourself unless I ask for one — submit the change and let Busabase apply my permissions to decide whether it merges now or waits for review. Reply to me in English.",
  },
  "zh-CN": {
    intro: "阅读并遵循 Busabase 智能体技能——它是唯一事实来源：",
    body: "按它的引导帮我把工作区设置好。除非我明确要求，否则不要自己指定合并策略——提交后让 Busabase 按我的权限决定是直接合并还是排队待审。请用简体中文回复我。",
  },
  "zh-TW": {
    intro: "閱讀並遵循 Busabase Agent Skill——它是唯一事實來源：",
    body: "依照它的引導幫我把工作區設定好。除非我明確要求，否則不要自己指定合併策略——提交後讓 Busabase 依我的權限決定是直接合併還是排隊等待審核。請用繁體中文回覆我。",
  },
  ja: {
    intro: "Busabase Agent Skill を読んで従ってください——これが唯一の信頼できる情報源です：",
    body: "オンボーディングに従ってセットアップしてください。私が明示的に指示しない限り、マージ方針を自分で指定しないでください。提出後は、直ちにマージするか審査待ちにするかを私の権限に基づいて Busabase が判断します。日本語で返信してください。",
  },
  ko: {
    intro: "Busabase Agent Skill을 읽고 따르세요. 이것이 유일한 기준입니다:",
    body: "온보딩 안내에 따라 저를 위해 설정해 주세요. 제가 요청하지 않는 한 병합 정책을 직접 정하지 마세요. 변경 사항을 제출하면 Busabase가 제 권한에 따라 바로 병합할지, 리뷰를 기다릴지 결정합니다. 한국어로 답해 주세요.",
  },
  es: {
    intro: "Lee y sigue la Busabase Agent Skill — es la única fuente de verdad:",
    body: "Sigue su incorporación para configurarme todo. No elijas tú una política de fusión a menos que yo te la pida: envía el cambio y deja que Busabase aplique mis permisos para decidir si se fusiona ahora o espera revisión. Respóndeme en español.",
  },
  pt: {
    intro: "Leia e siga a Busabase Agent Skill — ela é a única fonte de verdade:",
    body: "Siga o onboarding dela para me configurar. Não escolha uma política de mesclagem por conta própria, a menos que eu peça: envie a alteração e deixe o Busabase aplicar minhas permissões para decidir se ela é mesclada agora ou aguarda revisão. Responda em português.",
  },
  vi: {
    intro: "Hãy đọc và làm theo Busabase Agent Skill — đây là nguồn sự thật duy nhất:",
    body: "Làm theo phần làm quen của nó để thiết lập cho tôi. Đừng tự chọn chính sách hợp nhất trừ khi tôi yêu cầu — hãy gửi thay đổi và để Busabase áp dụng quyền của tôi để quyết định hợp nhất ngay hay chờ duyệt. Hãy trả lời tôi bằng tiếng Việt.",
  },
  fr: {
    intro: "Lisez et suivez le Busabase Agent Skill — c'est l'unique source de vérité :",
    body: "Suivez son accueil pour me configurer. Ne choisissez pas vous-même de politique de fusion sauf si je vous le demande — soumettez la modification et laissez Busabase appliquer mes autorisations pour décider si elle est fusionnée tout de suite ou attend une revue. Répondez-moi en français.",
  },
  de: {
    intro: "Lesen und befolgen Sie den Busabase Agent Skill — er ist die einzige Wahrheitsquelle:",
    body: "Folgen Sie seinem Onboarding, um mich einzurichten. Wählen Sie nicht selbst eine Merge-Richtlinie, es sei denn, ich verlange es — reichen Sie die Änderung ein und lassen Sie Busabase anhand meiner Berechtigungen entscheiden, ob sie sofort gemergt wird oder auf Review wartet. Antworten Sie mir auf Deutsch.",
  },
};

export function createAgentSkillPrompt(
  skillUrl: string,
  lang?: string,
  targetSpaceId?: string,
): string {
  const locale: CoreLocale = isCoreLocale(lang) ? lang : "en";
  const targetLine = targetSpaceId ? PROMPT_TARGET_LINE[locale](targetSpaceId) : "";
  const { intro, body } = PROMPT_COPY[locale];

  return `${intro}
${skillUrl}
${targetLine}

${body}`;
}
