const SUPABASE_PROJECT_REF_PATTERN = /^[a-z0-9]{20}$/;

const isValidProjectRef = (value: string): boolean => SUPABASE_PROJECT_REF_PATTERN.test(value);

const hasExplicitAuthorityPort = (value: string): boolean => {
  const authority = value.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)/i)?.[1] ?? "";
  return authority.includes(":");
};

const hasSafeUrlAuthority = (url: URL, source: string): boolean =>
  url.protocol === "https:" &&
  url.username === "" &&
  url.password === "" &&
  url.port === "" &&
  !hasExplicitAuthorityPort(source);

export function normalizeSupabaseProjectRef(value: string): string | null {
  const candidate = value.trim();

  if (isValidProjectRef(candidate)) {
    return candidate;
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }

  if (!hasSafeUrlAuthority(url, candidate)) {
    return null;
  }

  if (url.hostname === "supabase.com") {
    const pathSegments = url.pathname.split("/");
    if (
      pathSegments[1] === "dashboard" &&
      pathSegments[2] === "project" &&
      isValidProjectRef(pathSegments[3] ?? "")
    ) {
      return pathSegments[3] ?? null;
    }
    return null;
  }

  if (url.hostname === "mcp.supabase.com") {
    if (url.pathname !== "/mcp" && url.pathname !== "/mcp/") {
      return null;
    }

    const projectRefs = url.searchParams.getAll("project_ref");
    if (projectRefs.length === 1 && isValidProjectRef(projectRefs[0] ?? "")) {
      return projectRefs[0] ?? null;
    }
    return null;
  }

  const hostnameSegments = url.hostname.split(".");
  if (
    hostnameSegments.length === 3 &&
    hostnameSegments[1] === "supabase" &&
    hostnameSegments[2] === "co" &&
    isValidProjectRef(hostnameSegments[0] ?? "")
  ) {
    return hostnameSegments[0] ?? null;
  }

  return null;
}
