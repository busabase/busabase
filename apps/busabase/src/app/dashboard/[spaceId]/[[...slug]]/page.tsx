import { AgentGuidePointer } from "busabase-core/agent-guide-pointer";
import { AGENT_GUIDE_VIEW } from "busabase-core/agent-guide-response";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { LOCAL_SPACE_ID } from "~/lib/dashboard-routes";
import { renderDashboardPage } from "../../dashboard-page";

interface DashboardCatchAllPageProps {
  params: Promise<{
    slug?: string[];
    spaceId: string;
  }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export const dynamic = "force-dynamic";

export default async function DashboardCatchAllPage({
  params,
  searchParams,
}: DashboardCatchAllPageProps) {
  const { slug, spaceId } = await params;
  if (spaceId !== LOCAL_SPACE_ID) {
    notFound();
  }

  const resolvedSearchParams = await searchParams;
  const initialPath = slug?.length ? `/${slug.join("/")}` : "/home";
  const query = new URLSearchParams();

  for (const [key, value] of Object.entries(resolvedSearchParams)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        query.append(key, item);
      }
    } else if (value !== undefined) {
      query.set(key, value);
    }
  }

  const dashboard = await renderDashboardPage(
    query.size > 0 ? `${initialPath}?${query.toString()}` : initialPath,
  );
  const requestHeaders = await headers();
  const origin = `${requestHeaders.get("x-forwarded-proto") ?? "http"}://${requestHeaders.get("host")}`;
  const path = `/dashboard/${LOCAL_SPACE_ID}${initialPath}`;
  return (
    <>
      <AgentGuidePointer href={`${origin}${path}?view=${AGENT_GUIDE_VIEW}`} />
      {dashboard}
    </>
  );
}
