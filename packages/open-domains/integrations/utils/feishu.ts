/**
 * The pure part of connecting Feishu / Lark: which permissions are asked for,
 * which tools of the official remote MCP server are offered, and where each
 * brand lives. The protocol calls are in `../logic/feishu`.
 */

/** A tenant is on Feishu (China) or Lark (international); each has its own hosts. */
export type FeishuBrand = "feishu" | "lark";

export const FEISHU_ENDPOINTS: Readonly<Record<FeishuBrand, { accounts: string; mcp: string }>> = {
  feishu: { accounts: "https://accounts.feishu.cn", mcp: "https://mcp.feishu.cn/mcp" },
  lark: { accounts: "https://accounts.larksuite.com", mcp: "https://mcp.larksuite.com/mcp" },
};

/** Needs an administrator's review in an organisation that reviews permissions. */
export const FEISHU_SEARCH_SCOPE = "search:docs:read";

/**
 * Exactly what the official server's cloud-doc tools need, plus `offline_access`
 * for a refresh token. Feishu gives a scan-created app far more than this, so
 * every refresh asks for these only (seen on a real account, 2026-12-24: 152
 * permissions without the list, 18 with it).
 */
export const FEISHU_DOC_SCOPES: readonly string[] = [
  "offline_access",
  FEISHU_SEARCH_SCOPE,
  "wiki:wiki:readonly",
  "wiki:node:read",
  "wiki:node:create",
  "docx:document:readonly",
  "docx:document:create",
  "docx:document:write_only",
  "docs:document.comment:read",
  "docs:document.comment:create",
  "docs:document.media:download",
  "docs:document.media:upload",
  "board:whiteboard:node:read",
  "board:whiteboard:node:create",
  "task:task:read",
  "im:chat:read",
  "contact:user:search",
  "contact:contact.base:readonly",
  "contact:user.base:readonly",
];

const FEISHU_DOC_TOOLS = [
  "search-doc",
  "fetch-doc",
  "list-docs",
  "create-doc",
  "update-doc",
  "get-comments",
  "add-comments",
  "fetch-file",
  "search-user",
  "get-user",
] as const;

/** What to ask for on a refresh: our list, cut down to what the person was granted. */
export const narrowFeishuScopes = (granted: readonly string[]): string[] =>
  FEISHU_DOC_SCOPES.filter((scope) => granted.includes(scope));

/**
 * The headers the official remote MCP server signs a user in with. It offers no
 * tool at all without the allow list, and `search-doc` only fails without the
 * search permission, so it is left out then.
 */
export const feishuMcpHeaders = (
  accessToken: string,
  options: { search: boolean },
): Record<string, string> => ({
  "X-Lark-MCP-UAT": accessToken,
  "X-Lark-MCP-Allowed-Tools": FEISHU_DOC_TOOLS.filter(
    (tool) => options.search || tool !== "search-doc",
  ).join(","),
});
