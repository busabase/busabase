"use client";

import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { AirAppRunnerKind } from "busabase-contract/domains/airapp/contract";
import type { NodeVO } from "busabase-contract/types";
import { BusabaseAgentSkillButton } from "busabase-core/dashboard/agent-skill-button";
import { GithubIcon } from "busabase-core/dashboard/brand-icons";
import {
  type AgentIntegrationTarget,
  type BusabaseDashboardChrome,
  BusabaseDashboardShell as CoreDashboardShell,
} from "busabase-core/dashboard/dashboard-shell";
import type { MoveNodePayload } from "busabase-core/dashboard/use-move-node";
import { useAppBranding } from "busabase-core/domains/settings/hooks/use-app-branding";
import {
  openCalendarHref,
  taskLayoutHref,
} from "busabase-core/domains/tasks/hooks/use-task-layout";
import { useCoreI18n } from "busabase-core/i18n";
import { DropdownMenuItem, DropdownMenuSeparator } from "kui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "kui/sidebar";
import {
  Activity,
  Archive,
  BookOpen,
  Bot,
  CalendarClock,
  CalendarDays,
  ExternalLink,
  GitPullRequest,
  Globe,
  Images,
  Inbox,
  LayoutGrid,
  Link2,
  ListTodo,
  MessageCircle,
  MessagesSquare,
  Network,
  Shapes,
} from "lucide-react";
import { mergeSearchIntoHref, useAddDemoParam } from "openlib/ui/dashboard";
import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { useLocation, useSearch } from "wouter";
import { useSPA } from "~/components/spa/spa-context";
import { SettingsDialog } from "~/domains/settings/components/settings-dialog";
import { getLanguageOptions } from "~/i18n/config";
import { useBusabaseAppLL } from "~/i18n/use-app-ll";

const BUSABASE_LOGO = "/icon.svg";

/**
 * The hosted forum. Absolute on purpose: a self-hosted instance has no
 * /community route of its own, so a relative link would 404 exactly where the
 * user needed help.
 */
const COMMUNITY_FORUM_URL = "https://busabase.com/community";

interface BusabaseDashboardShellProps {
  children: ReactNode;
  availableAirAppEngines?: AirAppRunnerKind[];
  /** Engines an operator could turn on here. Shown disabled, with that reason. */
  notConfiguredAirAppEngines?: AirAppRunnerKind[];
  waitingCount?: number;
  nodes: NodeVO[];
  onSearchClick: () => void;
  onCreateClick: (parent?: { id: string; name: string }) => void;
  /** Opens the "Install from GitHub" dialog from the local workspace menu. */
  onInstallClick?: () => void;
  /** oRPC query utils — forwarded to the core shell to power the sidebar "•••" → Permissions entry. */
  orpc?: BusabaseQueryUtils;
  /** Wires up sidebar drag-and-drop and the "Move to…" dialog; omit to leave the tree read-only. */
  onMoveNode?: (
    payload: MoveNodePayload,
    options?: { onSuccess?: () => void; onError?: () => void },
  ) => void;
  /** Resolved active locale (drives sidebar/content i18n). */
  locale: string;
  /** Saved preference shown in the switcher — `"auto"` or a concrete locale. */
  languagePref: string;
  onLocaleChange: (locale: string) => void;
  /** Ids of nodes whose children are currently being lazy-fetched. */
  loadingNodeIds?: Set<string>;
  /** True while the initial workspace node tree is loading. */
  nodesLoading?: boolean;
  /** Fired when a depth-boundary folder is expanded for the first time. */
  onExpandNode?: (nodeId: string) => void;
  /** Server-authoritative descendant check, gates cross-branch drag-and-drop drops. */
  checkIsDescendant?: (params: { nodeId: string; potentialAncestorId: string }) => Promise<boolean>;
  /**
   * Connection guidance for the sidebar's Agent-prompts dialog. Forwarded rather
   * than re-derived here so the sidebar, the node toolbars and the install
   * dialog all name the same edition and origin.
   */
  agentIntegration?: AgentIntegrationTarget;
  /**
   * Known-node cache scope, forwarded to the core shell so its sidebar
   * "Recent" filter reads the very cache `BusabaseDashboard` writes. Must be
   * the same value this app passes the dashboard (`CACHE_SPACE_KEY`).
   */
  cacheSpaceKey?: string;
  /** Viewer half of that scope. Omitted here — this app has no signed-in user. */
  currentUserId?: string | null;
}

/**
 * Open-source adapter for the shared `busabase-core` workbench shell. There is no
 * login here, so the chrome is a single fixed local workspace. It still uses the
 * shared Space Selector so workspace identity and plan read exactly like Cloud;
 * only account and multi-workspace actions are inert.
 */
export function BusabaseDashboardShell({
  waitingCount,
  availableAirAppEngines,
  notConfiguredAirAppEngines,
  children,
  nodes,
  onSearchClick,
  onCreateClick,
  onInstallClick,
  orpc,
  onMoveNode,
  locale,
  languagePref,
  onLocaleChange,
  loadingNodeIds,
  nodesLoading,
  onExpandNode,
  checkIsDescendant,
  agentIntegration,
  cacheSpaceKey,
  currentUserId,
}: BusabaseDashboardShellProps) {
  const { activeSpace, spaces, unreadCount, user } = useSPA();
  const [location, navigate] = useLocation();
  const currentSearch = useSearch();
  const addDemoParam = useAddDemoParam();
  const navigateInWorkspace = (path: string) =>
    navigate(addDemoParam(mergeSearchIntoHref(path, currentSearch)));
  const LL = useBusabaseAppLL(locale);
  const coreMessages = useCoreI18n();
  const [settingsDialogOpen, setSettingsDialogOpen] = useState(false);
  // Which tab the dialog opens on: Vault when a workflow step's "Open Vault
  // settings" link opened it, otherwise wherever the person left it.
  const [settingsInitialTab, setSettingsInitialTab] = useState<"vault" | undefined>(undefined);
  const currentPath = location.split("?")[0];
  const branding = useAppBranding();
  const languageOptions = useMemo(
    () => getLanguageOptions(locale === "zh-CN" || locale === "ja" ? locale : "en"),
    [locale],
  );

  // Built-in defaults — also what the Branding settings tab shows as placeholders.
  const brandingDefaults = {
    name: LL.shell.localSpaceName(),
    description: LL.shell.approvalFirstKb(),
    logoUrl: BUSABASE_LOGO,
  };
  // A white-labelled instance overrides the top-left slot's name/description/logo.
  // Everything else (the workspace dropdown with Inbox/Activity/Settings/…) is
  // deliberately left intact, so nothing becomes unreachable after branding.
  const brandedLogo = branding?.logoUrl || BUSABASE_LOGO;
  const brandedName = branding?.name || activeSpace.name;
  const brandedDescription = branding?.description
    ? branding.description
    : branding?.name || branding?.logoUrl
      ? brandingDefaults.description
      : undefined;

  const chrome: BusabaseDashboardChrome = {
    activeSpace: {
      id: activeSpace.id,
      logo: brandedLogo,
      name: brandedName,
      plan: LL.shell.localPlan(),
      description: brandedDescription,
    },
    appLogo: brandedLogo,
    footerExtra: (
      <>
        <BusabaseAgentSkillButton
          defaultOrigin="http://localhost:15419"
          edition="desktop"
          lang={locale}
        />
        {/* There is no account menu in the open-source app (`hideUserMenu`), so
            the sidebar footer is the only place a self-hosted user can be told
            where to ask a question and read what others already answered. */}
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild tooltip={LL.shell.communityForum()}>
              <a href={COMMUNITY_FORUM_URL} target="_blank" rel="noopener noreferrer">
                <MessagesSquare />
                <span>{LL.shell.communityForum()}</span>
                <ExternalLink className="ml-auto size-3 opacity-50" />
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </>
    ),
    hideUserMenu: true,
    isLoadingSpaces: false,
    spaces: spaces.map((space) => ({
      id: space.id,
      logo: brandedLogo,
      name: space.id === activeSpace.id ? brandedName : space.name,
      plan: LL.shell.localPlan(),
    })),
    unreadCount,
    user: { avatar: user.avatar, email: user.email, name: user.name },
    onAccountClick: () => undefined,
    onNotificationClick: () => undefined,
    onSignOut: () => undefined,
    onSpaceSettingsClick: () => {
      setSettingsInitialTab(undefined);
      setSettingsDialogOpen(true);
    },
    // The workspace-wide destinations. Activity and the rest live here rather than in
    // the sidebar so the resting sidebar is its pinned rows and the node tree;
    // opening one surfaces it as the shell's single contextual sidebar row.
    spaceSelectorExtraMenuItems: (
      <>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/inbox")}
          className={currentPath === "/inbox" ? "bg-accent" : undefined}
        >
          <Inbox />
          <span>{coreMessages.nav.inbox}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace(taskLayoutHref("/tasks", "list"))}
          className={currentPath.startsWith("/tasks") ? "bg-accent" : undefined}
        >
          <ListTodo />
          <span>{coreMessages.nav.tasks}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/change-requests")}
          // One change keeps its address under /inbox, and belongs to this page.
          className={/^\/(change-requests|inbox\/)/.test(currentPath) ? "bg-accent" : undefined}
        >
          <GitPullRequest />
          <span>{coreMessages.nav.changeRequests}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/comments")}
          className={currentPath.startsWith("/comments") ? "bg-accent" : undefined}
        >
          <MessageCircle />
          <span>{coreMessages.nav.comments}</span>
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => navigateInWorkspace(openCalendarHref)}>
          <CalendarDays />
          <span>{coreMessages.nav.calendar}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/activity")}
          className={currentPath === "/activity" ? "bg-accent" : undefined}
        >
          <Activity />
          <span>{coreMessages.nav.activity}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/schedules")}
          className={currentPath === "/schedules" ? "bg-accent" : undefined}
        >
          <CalendarClock />
          <span>{coreMessages.nav.schedules}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/archived")}
          className={currentPath === "/archived" ? "bg-accent" : undefined}
        >
          <Archive />
          <span>{coreMessages.nav.archive}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/assets")}
          className={currentPath.startsWith("/assets") ? "bg-accent" : undefined}
        >
          <Images />
          <span>{coreMessages.nav.assets}</span>
        </DropdownMenuItem>
        {/* Space-level public-share audit. Ungated here, unlike the cloud
            host: this single-tenant install has one owner, and busabase-core's
            own permission seam defaults them to `manage`. */}
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/shared")}
          className={currentPath === "/shared" ? "bg-accent" : undefined}
        >
          <Globe />
          <span>{coreMessages.nav.shared}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/embed-links")}
          className={currentPath === "/embed-links" ? "bg-accent" : undefined}
        >
          <Link2 />
          <span>{coreMessages.nav.embedLinks}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/agents")}
          className={currentPath.startsWith("/agents") ? "bg-accent" : undefined}
        >
          <Bot />
          <span>{coreMessages.nav.agents}</span>
        </DropdownMenuItem>
        {/* The skills and custom prompts agents look up first — for the person
            writing them to see all of them and try a sentence. */}
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/playbooks")}
          className={currentPath === "/playbooks" ? "bg-accent" : undefined}
        >
          <BookOpen />
          <span>{coreMessages.nav.playbooks}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/apps")}
          className={currentPath.startsWith("/apps") ? "bg-accent" : undefined}
        >
          <LayoutGrid />
          <span>{coreMessages.nav.apps}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/templates")}
          className={currentPath.startsWith("/templates") ? "bg-accent" : undefined}
        >
          <Shapes />
          <span>{coreMessages.nav.templates}</span>
        </DropdownMenuItem>
        {onInstallClick ? (
          <DropdownMenuItem onSelect={onInstallClick}>
            <GithubIcon />
            <span>{coreMessages.nav.installFromGithub}</span>
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          onSelect={() => navigateInWorkspace("/graph")}
          className={currentPath === "/graph" ? "bg-accent" : undefined}
        >
          <Network />
          <span>{LL.shell.graphView()}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
      </>
    ),
    spaceSelectorLabels: {
      settings: LL.shell.settings(),
      spaces: LL.shell.workspaces(),
    },
    userMenuLabels: {
      accountSettings: LL.shell.accountSettings(),
      logOut: LL.shell.logOut(),
      notifications: LL.shell.notifications(),
    },
  };

  return (
    <>
      <CoreDashboardShell
        waitingCount={waitingCount}
        agentIntegration={agentIntegration}
        availableAirAppEngines={availableAirAppEngines}
        notConfiguredAirAppEngines={notConfiguredAirAppEngines}
        chrome={chrome}
        locale={locale}
        nodes={nodes}
        orpc={orpc}
        onCreateClick={onCreateClick}
        onMoveNode={onMoveNode}
        onSearchClick={onSearchClick}
        loadingNodeIds={loadingNodeIds}
        nodesLoading={nodesLoading}
        onExpandNode={onExpandNode}
        checkIsDescendant={checkIsDescendant}
        cacheSpaceKey={cacheSpaceKey}
        currentUserId={currentUserId}
        onOpenVaultSettings={() => {
          setSettingsInitialTab("vault");
          setSettingsDialogOpen(true);
        }}
      >
        {children}
      </CoreDashboardShell>
      <SettingsDialog
        labels={LL.settingsDialog}
        locale={locale}
        vaultLabels={LL.vaultSettings}
        webhookLabels={LL.webhookSettings}
        cloudConnectLabels={LL.cloudConnect}
        brandingLabels={LL.appBranding}
        filePreviewLabels={LL.filePreviewSettings}
        brandingDefaults={brandingDefaults}
        initialTab={settingsInitialTab}
        open={settingsDialogOpen}
        onOpenChange={setSettingsDialogOpen}
        languageOptions={languageOptions}
        languagePref={languagePref}
        onLocaleChange={onLocaleChange}
      />
    </>
  );
}
