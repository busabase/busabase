/**
 * Pure readers for tool payloads.
 *
 * Agents disagree on spelling (`file_path` / `filePath` / `path`, `command` /
 * `cmd` / `["bash","-lc",…]`), and both chat protocols this package serves hand
 * those payloads over as `unknown`. Keeping the guessing here means a new
 * spelling is learned once, for every product.
 *
 * Isomorphic: no React, no DOM.
 */

export type ChatToolStatus =
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "cancelled"
  | "interrupted";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** First non-empty string found under `keys`. */
export function readString(value: unknown, ...keys: string[]): string | undefined {
  if (!isRecord(value)) return undefined;
  for (const key of keys) {
    const field = value[key];
    if (typeof field === "string" && field.trim()) return field;
  }
  return undefined;
}

export function readNumber(value: unknown, key: string): number | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === "number" ? field : undefined;
}

export function readStrings(value: unknown, key: string): string[] | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return Array.isArray(field)
    ? field.filter((item): item is string => typeof item === "string")
    : undefined;
}

export function readFilePath(input: unknown): string | undefined {
  return readString(input, "file_path", "filePath", "path", "filename");
}

/** The shell command, including Codex's `["bash", "-lc", "<script>"]` argv form. */
export function readCommand(input: unknown): string | undefined {
  const direct = readString(input, "command", "cmd", "script");
  if (direct) return direct;
  const argv = readStrings(input, "command") ?? readStrings(input, "cmd");
  if (!argv?.length) return undefined;
  const wrapped = argv.length === 3 && /^-\w*c$/.test(argv[1] ?? "");
  return wrapped ? argv[2] : argv.join(" ");
}

/** Text a tool printed or returned, or undefined when the result is structured. */
export function readOutputText(output: unknown, ...keys: string[]): string | undefined {
  if (typeof output === "string") return output;
  if (!isRecord(output)) return undefined;
  for (const key of keys) {
    const field = output[key];
    if (typeof field === "string") return field;
  }
  return undefined;
}

/** A tool's list result: an array under one of `keys`, or one entry per output line. */
export function readLines(output: unknown, ...keys: string[]): string[] {
  const split = (text: string) => text.split("\n").filter((line) => line.trim().length > 0);
  if (typeof output === "string") return split(output);
  for (const key of keys) {
    const list = readStrings(output, key);
    if (list) return list;
  }
  const text = readOutputText(output, "output", "stdout", "content", "text");
  return text === undefined ? [] : split(text);
}

/** Normalize a tool name for lookup (lowercase, spaces/hyphens → `_`). */
export function normalizeToolName(toolName: string): string {
  return toolName.toLowerCase().replace(/[\s-]/g, "_");
}

export function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 3)}…` : value;
}

const PREFERRED_KEYS = [
  "command",
  "cmd",
  "script",
  "file_path",
  "filePath",
  "path",
  "filename",
  "pattern",
  "query",
  "search",
  "url",
  "uri",
  "prompt",
  "text",
];

/** The one-line detail shown after a tool's name: its command, path, query or URL. */
export function toolDetail(toolName: string, input: unknown): string | null {
  if (!isRecord(input)) return null;
  const lower = toolName.toLowerCase().replace(/[_\s-]/g, "");

  if (lower === "bash" || lower === "execute" || lower === "shell" || lower === "runcmd") {
    const command = readCommand(input);
    if (command) return clip(command, 80);
  }
  if (/read|write|edit|create/.test(lower)) {
    const path = readFilePath(input);
    if (path) return path;
  }
  if (/search|grep|find/.test(lower)) {
    const query = readString(input, "query", "pattern", "search", "regex");
    if (query) return clip(query, 60);
  }
  if (/fetch|url|browse/.test(lower)) {
    const url = readString(input, "url", "uri", "link");
    if (url) return clip(url, 80);
  }
  const description = readString(input, "description", "desc", "summary", "reason");
  if (description) return clip(description, 80);
  const preferred = readString(input, ...PREFERRED_KEYS);
  if (preferred) return clip(preferred, 80);

  const primitive = Object.values(input).find(
    (value) =>
      (typeof value === "string" && value.trim()) ||
      typeof value === "number" ||
      typeof value === "boolean",
  );
  if (typeof primitive === "string") return clip(primitive, 80);
  return primitive === undefined ? null : String(primitive);
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  ts: "tsx",
  tsx: "tsx",
  js: "jsx",
  jsx: "jsx",
  py: "python",
  go: "go",
  rs: "rust",
  rb: "ruby",
  java: "java",
  css: "css",
  scss: "scss",
  html: "html",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  md: "markdown",
  mdx: "mdx",
  sh: "bash",
  bash: "bash",
  sql: "sql",
  toml: "toml",
};

/** Highlighter language for a file path; `text` when unknown. */
export function languageFromPath(path: string | undefined): string {
  const extension = path?.split(".").pop()?.toLowerCase();
  return (extension && LANGUAGE_BY_EXTENSION[extension]) || "text";
}
