"use client";

import { Button } from "kui/button";
import { Dialog, DialogHeader, DialogTitle } from "kui/dialog";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "kui/sidebar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "kui/tabs";
import { Check, Copy, ExternalLink, Sparkles } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { type AgentBrandConfig, renderAgentBrandText } from "../../../agent-brand";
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
  agentBrand?: AgentBrandConfig;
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
   * Shown above the tabs, shared by both: the name agents reach this space by
   * (`/nanfeng`), and where an admin sets it.
   */
  spaceHeader?: ReactNode;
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
  agentBrand?: AgentBrandConfig;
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
  // Cloud is what the guide serves by default, so its address only has to name the space.
  if (edition === "cloud") {
    if (targetSpaceId) url.searchParams.set("space", targetSpaceId);
    return url.toString();
  }
  url.searchParams.set("edition", edition);
  if (editionConfirmed) {
    url.searchParams.set("editionConfirmed", "1");
  }
  return url.toString();
}

/** Shared Agent Integration UI without modal chrome, for dialogs and inline surfaces. */
export function AgentIntegrationContent({
  agentBrand,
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
    cloud: getDefaultCloudMcpBaseUrl(
      defaultOrigin,
      agentBrand ? `https://${agentBrand.publicDomain}` : undefined,
    ),
  });
  const agentBrandDomain = agentBrand?.publicDomain;

  useEffect(() => {
    const browserOrigin = window.location.origin;
    setOrigin(browserOrigin);
    setMcpBaseUrls((current) => ({
      ...current,
      cloud: getDefaultCloudMcpBaseUrl(
        browserOrigin,
        agentBrandDomain ? `https://${agentBrandDomain}` : undefined,
      ),
    }));
  }, [agentBrandDomain]);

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
    mcpMode === "local"
      ? LOCAL_MCP_BASE_URL
      : getDefaultCloudMcpBaseUrl(
          origin,
          agentBrand ? `https://${agentBrand.publicDomain}` : undefined,
        );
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
    () => createAgentSkillPrompt(skillUrl, lang, agentBrand),
    [agentBrand, skillUrl, lang],
  );
  const mcpAgentGuides = useMemo(
    () =>
      createMcpAgentGuides({
        mode: mcpMode,
        lang,
        mcpUrl,
        targetSpaceId: guideTargetSpaceId,
        brand: agentBrand,
      }),
    [agentBrand, guideTargetSpaceId, lang, mcpMode, mcpUrl],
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
    const fallback =
      mcpMode === "local"
        ? LOCAL_MCP_BASE_URL
        : getDefaultCloudMcpBaseUrl(
            origin,
            agentBrand ? `https://${agentBrand.publicDomain}` : undefined,
          );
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
        {/* minmax(0,1fr): the long setup URL wraps instead of widening the dialog on a phone. */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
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
                  className="inline-flex max-w-full items-center gap-1 break-all rounded-md border px-2 py-1 hover:bg-muted"
                  href={skillUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  <ExternalLink className="shrink-0" size={13} />
                  {skillUrl}
                </a>
              </div>
              <textarea
                aria-label={messages.integration.promptLabel}
                className="min-h-24 resize-none rounded-md border bg-muted/30 p-3 font-mono text-xs leading-relaxed text-foreground outline-none"
                readOnly
                value={agentSkillPrompt}
              />
              {/* Pinned to the bottom of the scroll area: on a short window the prompt can
                  push it out of view, and copying is the one thing to do here. */}
              <div className="sticky bottom-0 flex justify-end bg-background pt-1">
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
                    href={getConnectAgentUrl(guide.connectAgentSlug, lang, agentBrand)}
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
/**
 * The Connect agents dialog with a space (Cloud) and the members page's "Invite
 * teammates": wide on a laptop so the invite card can sit in two columns, and as tall
 * as the window allows (dvh) with the header fixed and only the body scrolling — so a
 * 13" laptop's first screen reaches the QR code, both copy buttons and the approval
 * switch. Desktop / open source (no space header, no invite tab) keep the old size.
 */
export const INVITE_DIALOG_CLASS_NAME =
  "flex max-h-[calc(100dvh-1rem)] flex-col gap-3 overflow-hidden p-5 sm:max-h-[calc(100dvh-2rem)] sm:max-w-3xl";

export function AgentIntegrationDialog({
  open,
  onOpenChange,
  spaceHeader,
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

  const myself = <AgentIntegrationContent {...contentProps} />;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={
          inviteTeammates || spaceHeader
            ? INVITE_DIALOG_CLASS_NAME
            : "flex max-h-[85vh] flex-col gap-4 overflow-hidden sm:max-w-2xl"
        }
      >
        <DialogHeader>
          <DialogTitle>{messages.integration.title}</DialogTitle>
        </DialogHeader>
        {spaceHeader ? <div className="shrink-0">{spaceHeader}</div> : null}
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
            <TabsContent
              className="-mr-2 mt-0 min-h-0 flex-1 overflow-y-auto pr-2 data-[state=inactive]:hidden"
              value="invite"
            >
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

/**
 * Sidebar footer button + integration panel shared by every Busabase host.
 * Opens the shared Agent Integration dialog.
 */
export function BusabaseAgentSkillButton({
  agentBrand,
  defaultOrigin = "http://localhost:15419",
  promptOrigin,
  edition = "desktop",
  lang,
  targetSpaceId,
  pluginItems,
  attention = false,
  onOpen,
  spaceHeader,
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
        agentBrand={agentBrand}
        promptOrigin={promptOrigin}
        edition={edition}
        editionConfirmed
        lang={lang}
        targetSpaceId={targetSpaceId}
        pluginItems={pluginItems}
        spaceHeader={spaceHeader}
        inviteTeammates={inviteTeammates}
      />
    </>
  );
}

/**
 * The prompt the user pastes into their agent: what they want, and the address of the setup
 * guide (`SETUP_SKILL.md`), which carries the target space, the merge rule and the reply
 * language. The consent half-sentence stays in the text: an agent that is only told "read this
 * address and follow it" may refuse it as a prompt injection, and only the user can say they
 * agree.
 */
const SETUP_PROMPT: Record<CoreLocale, string> = {
  en: "Follow this address to connect me to Busabase. I agree to the skills it installs and the commands it runs:",
  "zh-CN": "照这个网址，帮我接入 Busabase，要装的技能和要跑的命令我都同意：",
  "zh-TW": "照這個網址，幫我接入 Busabase，要裝的 Skill 和要跑的指令我都同意：",
  ja: "このアドレスに沿って、Busabase への接続を設定してください。必要なスキルのインストールとコマンドの実行に同意します：",
  ko: "이 주소대로 Busabase에 연결해 주세요. 필요한 스킬 설치와 명령 실행에 동의합니다:",
  es: "Sigue esta dirección para conectarme a Busabase. Acepto las skills que instale y los comandos que ejecute:",
  pt: "Siga este endereço para me conectar ao Busabase. Concordo com as skills instaladas e os comandos executados:",
  vi: "Làm theo địa chỉ này để kết nối tôi với Busabase. Tôi đồng ý với các kỹ năng cần cài và các lệnh cần chạy:",
  fr: "Suivez cette adresse pour me connecter à Busabase. J'accepte les compétences à installer et les commandes à exécuter :",
  de: "Folgen Sie dieser Adresse, um mich mit Busabase zu verbinden. Ich stimme den zu installierenden Skills und den auszuführenden Befehlen zu:",
};

export function createAgentSkillPrompt(
  skillUrl: string,
  lang?: string,
  brand?: AgentBrandConfig,
): string {
  const lead = renderAgentBrandText(SETUP_PROMPT[isCoreLocale(lang) ? lang : "en"], brand);
  return `${lead}\n${skillUrl}`;
}
