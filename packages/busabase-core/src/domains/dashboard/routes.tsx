import { listNodeTypes } from "busabase-contract/domains";
import type { ReactNode } from "react";
import type { CoreI18nMessages } from "../../i18n";

/** A wouter route for the workbench SPA (path → element, with breadcrumb/title). */
export interface BusabaseRouteConfig {
  path: string;
  component: ReactNode;
  breadcrumb: string;
  title?: string;
}

/**
 * Workbench SPA routes — every path renders the SAME `BusabaseDashboard` element,
 * which reads the wouter location to pick the active view (inbox / base / record
 * / skill / doc …). Shared by every Busabase host (open-source `apps/busabase` + cloud
 * `busabase-dashboard`); the host's `SPARouteRenderer` consumes the result.
 */
export const getBusabaseDashboardRoutes = (
  dashboard: ReactNode,
  messages?: CoreI18nMessages,
): BusabaseRouteConfig[] => {
  const translatedNodeLabels: Record<string, string> | undefined = messages
    ? {
        airapp: messages.nodeDetail.airapp,
        doc: messages.nodeDetail.doc,
        drive: messages.nodeDetail.drive,
        file: messages.nodeDetail.file,
        folder: messages.nodeDetail.folder,
        form: messages.nodeDetail.form,
        html: messages.nodeDetail.html,
        skill: messages.nodeDetail.skill,
        whiteboard: messages.nodeDetail.whiteboard,
        workflow: messages.nodeDetail.workflow,
      }
    : undefined;
  // Detail routes for simple node types (skill, doc, …) come from the node-type
  // registry: any `hasDetail` type gets `/{type}/:slug`. `base` is excluded — it
  // owns the bespoke sub-routes (design / new / view / record) below.
  const detailTypeRoutes: BusabaseRouteConfig[] = listNodeTypes()
    .filter((nodeType) => nodeType.capabilities.hasDetail && nodeType.type !== "base")
    .flatMap((nodeType) => [
      // Specific-before-generic: `/{type}/:slug/activity` must be listed before
      // `/{type}/:slug` below, since route lookups use `Array.find` (first match
      // wins) and the generic route would otherwise swallow "activity" as :slug.
      {
        path: `/${nodeType.type}/:slug/activity`,
        component: dashboard,
        breadcrumb: messages?.nodeDetail.activity ?? "Activity",
        title: messages?.nodeDetail.activity ?? "Activity",
      },
      {
        path: `/${nodeType.type}/:slug`,
        component: dashboard,
        breadcrumb: translatedNodeLabels?.[nodeType.type] ?? nodeType.label,
        title: translatedNodeLabels?.[nodeType.type] ?? nodeType.label,
      },
    ]);

  return [
    // `/` and `/home` are the same landing digest — Inbox is no longer the
    // default destination, it's one of the places Home points at.
    {
      path: "/",
      component: dashboard,
      breadcrumb: messages?.routes.home ?? "Home",
      title: messages?.routes.home ?? "Home",
    },
    {
      path: "/home",
      component: dashboard,
      breadcrumb: messages?.routes.home ?? "Home",
      title: messages?.routes.home ?? "Home",
    },
    // Full-page search. Needs an entry HERE as well as a branch in the
    // dashboard's `activeView`: this table is what the SPA router matches
    // against, so a view with no pattern renders "route not found" no matter
    // what `activeView` would have returned.
    {
      path: "/search",
      component: dashboard,
      breadcrumb: messages?.routes.search ?? "Search",
      title: messages?.routes.search ?? "Search",
    },
    {
      // Space-level Playbooks page (agent-playbook-discovery.md §11b H2). Needs
      // an entry HERE as well as a branch in the dashboard's `activeView`.
      path: "/playbooks",
      component: dashboard,
      breadcrumb: messages?.routes.playbooks ?? "Playbooks",
      title: messages?.routes.playbooks ?? "Playbooks",
    },
    {
      path: "/inbox",
      component: dashboard,
      breadcrumb: messages?.routes.inbox ?? "Inbox",
      title: messages?.routes.inbox ?? "Inbox",
    },
    {
      path: "/inbox/:changeRequestId/:operationId",
      component: dashboard,
      breadcrumb: messages?.routes.operation ?? "Operation",
      title: messages?.routes.operation ?? "Operation",
    },
    {
      path: "/inbox/:changeRequestId",
      component: dashboard,
      breadcrumb: messages?.routes.changeRequest ?? "Change Request",
      title: messages?.routes.changeRequest ?? "Change Request",
    },
    // The list of them, and one of them under the name of the list (`movedTo`).
    ...[
      "/change-requests",
      "/change-requests/:changeRequestId",
      "/change-requests/:changeRequestId/:operationId",
    ].map((path) => ({
      path,
      component: dashboard,
      breadcrumb: messages?.nav.changeRequests ?? "Change requests",
      title: messages?.nav.changeRequests ?? "Change requests",
    })),
    {
      path: "/comments",
      component: dashboard,
      breadcrumb: messages?.nav.comments ?? "Comments",
      title: messages?.nav.comments ?? "Comments",
    },
    {
      path: "/activity",
      component: dashboard,
      breadcrumb: messages?.routes.activity ?? "Activity",
      title: messages?.routes.activity ?? "Activity",
    },
    {
      // What people asked of each other: the list, one task, or one round of them.
      path: "/tasks",
      component: dashboard,
      breadcrumb: messages?.routes.tasks ?? "Tasks",
      title: messages?.routes.tasks ?? "Tasks",
    },
    {
      path: "/tasks/:taskId",
      component: dashboard,
      breadcrumb: messages?.routes.tasks ?? "Tasks",
      title: messages?.routes.tasks ?? "Tasks",
    },
    {
      // Space-level Schedules page: every workflow that runs on a schedule.
      path: "/schedules",
      component: dashboard,
      breadcrumb: messages?.routes.schedules ?? "Schedules",
      title: messages?.routes.schedules ?? "Schedules",
    },
    {
      path: "/archived",
      component: dashboard,
      breadcrumb: messages?.common.archived ?? "Archived",
      title: messages?.routes.archived ?? "Archived Bases",
    },
    {
      path: "/graph",
      component: dashboard,
      breadcrumb: messages?.routes.graph ?? "Graph",
      title: messages?.routes.graph ?? "Graph",
    },
    {
      path: "/agents",
      component: dashboard,
      breadcrumb: messages?.nav.agents ?? "Agents",
      title: messages?.nav.agents ?? "Agents",
    },
    {
      path: "/templates",
      component: dashboard,
      breadcrumb: messages?.nav.templates ?? "Templates",
      title: messages?.nav.templates ?? "Templates",
    },
    {
      // One template, addressed by its NAME rather than its catalog id: the id
      // is `<owner>/<repo>/<subdir>` and carries slashes, which a single path
      // segment cannot hold. A name is already slug-shaped and unique within a
      // catalog, so it round-trips cleanly and the URL stays readable.
      path: "/templates/:templateName",
      component: dashboard,
      breadcrumb: messages?.routes.template ?? "Template",
      title: messages?.routes.template ?? "Template",
    },
    {
      path: "/apps",
      component: dashboard,
      breadcrumb: messages?.nav.apps ?? "App Launcher",
      title: messages?.nav.apps ?? "App Launcher",
    },
    {
      // Specific-before-generic (see the trailing `/agents/:agentSlug` entry) —
      // route lookups use `Array.find`, first match wins.
      path: "/agents/new",
      component: dashboard,
      breadcrumb: messages?.agents.addAgent ?? "Add agent",
      title: messages?.agents.addAgent ?? "Add agent",
    },
    {
      path: "/agents/:agentSlug",
      component: dashboard,
      breadcrumb: messages?.actor.agent ?? "Agent",
      title: messages?.actor.agent ?? "Agent",
    },
    {
      path: "/members/:personId",
      component: dashboard,
      breadcrumb: messages?.identity.memberDetail ?? "Member",
      title: messages?.identity.memberDetail ?? "Member",
    },
    {
      path: "/assets",
      component: dashboard,
      breadcrumb: messages?.routes.assets ?? "Assets",
      title: messages?.routes.assets ?? "Assets",
    },
    {
      path: "/embed-links",
      component: dashboard,
      breadcrumb: messages?.routes.embedLinks ?? "Embed links",
      title: messages?.routes.embedLinks ?? "Embed links",
    },
    {
      path: "/assets/:assetId",
      component: dashboard,
      breadcrumb: messages?.routes.asset ?? "Asset",
      title: messages?.routes.asset ?? "Asset",
    },
    {
      // Space-level public-share audit. Needs an entry HERE as well as a
      // branch in the dashboard's `activeView` — this table is what the SPA
      // router matches against.
      path: "/shared",
      component: dashboard,
      breadcrumb: messages?.routes.shared ?? "Public shares",
      title: messages?.routes.shared ?? "Public shares",
    },
    ...detailTypeRoutes,
    {
      path: "/base/:slug",
      component: dashboard,
      breadcrumb: messages?.routes.base ?? "Base",
      title: messages?.routes.base ?? "Base",
    },
    {
      path: "/base/:slug/design",
      component: dashboard,
      breadcrumb: messages?.routes.baseDesign ?? "Base Design",
      title: messages?.routes.baseDesign ?? "Base Design",
    },
    {
      path: "/base/:slug/setup",
      component: dashboard,
      breadcrumb: messages?.routes.baseDesign ?? "Base Design",
      title: messages?.routes.baseDesign ?? "Base Design",
    },
    {
      path: "/base/:slug/new",
      component: dashboard,
      breadcrumb: messages?.routes.newRecord ?? "New Record",
      title: messages?.routes.newRecord ?? "New Record",
    },
    {
      // Specific-before-generic (see the trailing `/base/:slug/:viewId` entry
      // below) — route lookups use `Array.find`, first match wins, so
      // "activity" must not fall through to being parsed as a view id.
      path: "/base/:slug/activity",
      component: dashboard,
      breadcrumb: messages?.nodeDetail.activity ?? "Activity",
      title: messages?.nodeDetail.activity ?? "Activity",
    },
    {
      path: "/base/:slug/:viewId",
      component: dashboard,
      breadcrumb: messages?.routes.view ?? "View",
      title: messages?.routes.view ?? "View",
    },
    {
      path: "/base/:slug/:recordId/edit",
      component: dashboard,
      breadcrumb: messages?.routes.editRecord ?? "Edit Record",
      title: messages?.routes.editRecord ?? "Edit Record",
    },
    {
      // A 4-segment path (unlike `/base/:slug/activity` above) — it can't be
      // shadowed by the 3-segment `/base/:slug/:recordId` entry below, so no
      // specific-before-generic ordering is needed here.
      path: "/base/:slug/:recordId/activity",
      component: dashboard,
      breadcrumb: messages?.nodeDetail.activity ?? "Activity",
      title: messages?.nodeDetail.activity ?? "Activity",
    },
    {
      path: "/base/:slug/:recordId",
      component: dashboard,
      breadcrumb: messages?.routes.record ?? "Record",
      title: messages?.routes.record ?? "Record",
    },
  ];
};
