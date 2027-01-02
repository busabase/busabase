import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { MemberInviteLink } from "busabase-contract/contract/cloud";
import { changeMessage } from "busabase-contract/contract/create-message";
import { expandGrepGroups } from "busabase-contract/contract/grep-schemas";
import { customAgentPromptsSchema } from "busabase-contract/contract/node-agent-prompt-schemas";
import {
  BUSABASE_PLAYBOOK_HEADER,
  parsePlaybookRef,
} from "busabase-contract/contract/playbook-schemas";
import {
  BUSABASE_TASK_HEADER,
  parseTaskId,
  TASK_DRAFT_HINT,
} from "busabase-contract/domains/tasks/types";
import { BUSABASE_TASKS, TASK_SUPERSEDED_MCP_TOOLS } from "busabase-contract/tasks";
import {
  type BusabaseClient,
  type ResolvedConfig as BusabaseConfig,
  createBusabaseClient,
  DEFAULT_BASE_URL,
  getRecordByField,
  grepAssets,
  normalizeBaseUrl,
} from "busabase-sdk";
import {
  Command,
  CommanderError,
  InvalidArgumentError,
  Option,
  type OptionValues,
} from "commander";
import { agentClientHeaders } from "./agent-client.js";
import {
  activateLoggedInProfile,
  collectProfileStatus,
  collectSpaces,
  describeCredential,
  envOverrideNotes,
  findSpace,
  runAuthConfigList,
  runAuthConfigSet,
  runAuthRemove,
  runAuthStatus,
  runAuthSwitch,
  runSpaceList,
  runSpaceUse,
} from "./auth.js";
import { runBackup, runRestore } from "./backup/commands.js";
import { withStrictSnapshotTransport } from "./backup/export/snapshot-transport.js";
import { banner } from "./banner.js";
import {
  activeCredentialTarget,
  configJsonPath,
  currentProfileName,
  dotEnvPath,
  isMultiProfile,
  listProfileNames,
  loadConfigFile,
  profilePath,
  profilesDir,
  resolveCredentialTarget,
  setActiveCredentialTarget,
  type TargetSelector,
} from "./config-file.js";
import { readConnection } from "./connection.js";
import {
  type ContractProcedure,
  contractProcedures,
  kebab,
  matchRoute,
} from "./contract-catalog.js";
import { registerDaemonCommand } from "./daemon-command.js";
import {
  DOCTOR_BLIND_SPOTS,
  type DoctorCheck,
  detectInstalledSkill,
  detectMcpConfig,
  hasFailure,
  inferEdition,
  inspectEnvFile,
  inspectJsonFile,
  renderDoctor,
  summarize,
} from "./doctor.js";
import {
  DRY_RUN_NO_WRITE_NOTE,
  DryRunInterception,
  dryRunFetch,
  type ObservedRequest,
  observeRequests,
  renderDryRunPlan,
} from "./dry-run.js";
import {
  type ClassifiedError,
  CliHttpError,
  CliOutcomeError,
  classifyError,
  EXIT_CODES,
  errorEnvelope,
  formatErrorMessage,
  isExpiredAgentKey,
  isRouteMissing,
  toIssues,
} from "./errors.js";
import { type UploadedVersionAsset, uploadFileVersion } from "./file-version-command.js";
import { type OutputFormat, render, slim } from "./format.js";
import { isLeftOutOfIndex } from "./help-index.js";
import {
  agentConnectHint,
  type ConnectLinkResult,
  type IntegrationScope,
  type IntegrationToolsResult,
  integrationToolsCommand,
  requestConnectLink,
  waitForIntegration,
} from "./integrations-command.js";
import { inviteLinkNotice } from "./invite-link-notice.js";
import {
  type KeyExpiryObservation,
  observeKeyExpiry,
  takeKeyExpiryNotice,
} from "./key-expiry-notice.js";
import {
  assertCredentialNotExpired,
  authRecoveryHint,
  isInteractive,
  isLocalHost,
  matchesCredentialHost,
  maybeAutoRefresh,
  openBrowser,
  runLogin,
  runLogout,
  runRefresh,
} from "./login.js";
import { guessMimeType } from "./mime-type.js";
import { type CheckLayer, runCheck } from "./package/check.js";
import { runExport, runIndex, runInstall } from "./package/commands.js";
import { paginateAll } from "./paginate.js";
import { claimSingleAccountLogin, PENDING_RESUME_CODE } from "./pending-login.js";
import { registerPersonalTaskCommands } from "./personal-tasks-command.js";
import {
  type PlaybookKindFlag,
  PROMPTS_UNSUPPORTED,
  playbooksSearchCommand,
} from "./playbooks-command.js";
import {
  QR_DEFAULT_SIZE,
  QR_DISPLAY_HINT,
  QR_MAX_SIZE,
  QR_MIN_SIZE,
  renderQrAscii,
  safeQrOutputPath,
  writeQrPng,
} from "./qrcode-command.js";
import { withRetry } from "./retry.js";
import {
  describeEndpoint,
  listEndpoints,
  renderEndpoint,
  renderList,
  requiredLevelFor,
  sampleEndpointId,
} from "./schema-command.js";
import {
  BUSABASE_SKILLS_REPO,
  describeSkillUpdateOutcome,
  describeSkillUpdates,
  updateBusabaseSkills,
} from "./skill-auto-update.js";
import {
  buildRuntimeSkillDoc,
  installSkillDoc,
  parseSkillTopic,
  resolveSkillDocument,
  resolveSkillMode,
  resolveSkillsDir,
  SKILL_REGISTRY_HINT,
  SKILL_TOPICS,
  skillsDirDefaultHint,
} from "./skill-command.js";
import {
  buildSkillLinkDoc,
  removeSkillLink,
  resolveSkillIdentity,
  writeSkillLink,
} from "./skill-link.js";
import {
  homeSkillsDirs,
  legacySpaceIndexCleanupNotice,
  nodeSpaceIndexFs,
  removeLegacySpaceIndexes,
  renderSpaceOverview,
  SPACE_INDEX_NODE_TYPES,
  type SpaceIndexNode,
  type SpaceIndexSpace,
  selectIndexNodes,
  spaceIndexExclusionNotice,
} from "./space-index.js";
import {
  buildSpaceSkillDoc,
  removeSpaceSkill,
  resolveSpaceSkillDirs,
  searchSpaceSkillDirs,
  writeSpaceSkill,
} from "./space-skill.js";
import { spaceWelcomeGetCommand, spaceWelcomeSetCommand } from "./space-welcome-command.js";
import { registerTaskCommands } from "./task-command.js";
import { assertFoundByDay } from "./task-days.js";
import { type PeopleTaskCommandDeps, registerPeopleTaskCommands } from "./tasks-command.js";
import { checkForUpdate, compareVersions, updateChecksDisabled } from "./update-check.js";
import { uploadTextNotice } from "./upload-text-notice.js";
import {
  childEnvironment,
  describeSources,
  type NamedRuntimeResult,
  parseVaultNames,
  requestedNames,
  runWithValues,
  valuesToConceal,
} from "./vault-command.js";
import { findChangeRequestId, waitForChangeRequest } from "./wait.js";

/**
 * CLI config = the SDK's resolved client config plus the terminal-only `output`
 * mode and the resolved `retries` count. `output` never reaches the client
 * factory; it drives {@link render}. `retries` is already baked into `fetch`,
 * but is carried separately for commands that retry above the fetch layer.
 */
type ResolvedConfig = BusabaseConfig & {
  output: OutputFormat;
  retries: number;
  /** Set when the connection came from the other product's exported variables. */
  envPrefix?: string;
};

/** Public docs page covering every error below, for both Cloud and local. Linked from each error. */
const DOCS_TROUBLESHOOTING = "https://busabase.com/docs/troubleshooting";
const DOCS_MEMBERS = "https://busabase.com/docs/organizations";

// The field `type` arrives as a free-form CLI string; the typed contract narrows it
// to the field-type union. Server-side zod re-validates, so narrow with a cast here.
type FieldType = NonNullable<
  Parameters<BusabaseClient["bases"]["create"]>[0]["fields"]
>[number]["type"];
type BaseFieldInput = NonNullable<
  Parameters<BusabaseClient["bases"]["create"]>[0]["fields"]
>[number];
/** `output` saved in ~/.busabase/config.json, ignored unless it names a real format. */
function configuredOutput(): OutputFormat | undefined {
  const saved = loadConfigFile().output;
  return saved === "text" || saved === "table" || saved === "json" ? saved : undefined;
}

/** What this run's responses said about the end of the key in use. */
const keyExpiry: KeyExpiryObservation = {};

// A temporary account is a file selection, not permission to make it the global default.
// Only an explicit login --profile should activate another account after sign-in.
function loginTarget(activate = false): TargetSelector {
  const { path, profile } = activeCredentialTarget();
  if (!profile) return { config: path };
  if (activate) return { profile };
  // Name the file: `--profile` in the printed command would switch the active account back
  // if the user changed it while the sign-in was waiting for approval.
  return isMultiProfile() || profile !== currentProfileName()
    ? { config: profilePath(profile) }
    : {};
}

/**
 * Precedence: explicit flag > exported env var > credential file > default. Reading the
 * file directly means `busabase-cli` works straight after onboarding without a manual `source`,
 * while an exported env var still overrides the file.
 *
 * Which credential file that is comes from `--config` / `--profile` (see
 * {@link resolveCredentialTarget}); with neither, it is `~/.busabase/.env` exactly as before.
 * Pinning the target here — ahead of the first {@link readConnection} — means every later
 * read *and write* in this process (including login's token rotation) lands on the same file.
 */
function resolveConfig(
  opts: OptionValues,
  { strict = true, account = false }: { strict?: boolean; account?: boolean } = {},
): ResolvedConfig {
  setActiveCredentialTarget(
    resolveCredentialTarget({
      profile: opts.profile as string | undefined,
      config: opts.config as string | undefined,
    }),
  );
  const { API_KEY, BASE_URL, env, file, envPrefix } = readConnection(
    opts.baseUrl as string | undefined,
    // `account` commands manage this CLI's own sign-in, and a key passed by hand belongs to
    // this product's server. Neither may land on a server named by the other product's variables.
    { otherBrand: !account && opts.apiKey === undefined },
  );
  const retries = (opts.retries as number | undefined) ?? DEFAULT_RETRIES;
  return {
    baseUrl: BASE_URL,
    envPrefix,
    /**
     * The number itself, not just the `fetch` built from it. `backup` retries
     * at a level this wrapper cannot reach — see `FullExportOptions.retries` —
     * and has to honour the same flag, or `--retries` silently means nothing
     * for the one command whose failures cost hours.
     */
    retries,
    // The CLI has no --web-url flag yet; same-origin is the overwhelmingly common
    // case, matching busabase-sdk's own resolveConfig default.
    webUrl: env.BUSABASE_WEB_URL ?? file.BUSABASE_WEB_URL ?? BASE_URL,
    apiKey: (opts.apiKey as string | undefined) ?? API_KEY,
    spaceId:
      (opts.spaceId as string | undefined) ?? env.BUSABASE_SPACE_ID ?? file.BUSABASE_SPACE_ID,
    sourceChannel: "cli",
    playbook: resolvePlaybook(opts.playbook as string | undefined, strict),
    task: opts.task as string | undefined,
    // `x-busabase-agent`: which agent client (Claude Code, Codex…) is running
    // this CLI, so a key shared by several agents still says who did what.
    headers: agentClientHeaders(process.env),
    output: (opts.output as OutputFormat | undefined) ?? configuredOutput() ?? "text",
    // One wrapper serves the typed client (`createBusabaseClient` takes a
    // `fetch`) and `rawFetch`, so health / openapi / `api` retry the same way
    // every contract call does.
    fetch: observeKeyExpiry(withStrictSnapshotTransport(withRetry(fetch, { retries })), keyExpiry),
  };
}

const PLAYBOOK_FORMAT_HINT =
  "expected `skill:<nodeId>` or `prompt:<nodeId>:<key>` (copy it from `busabase-cli playbooks search`)";

/**
 * `--playbook` beats `BUSABASE_PLAYBOOK`. The flag is already validated by its
 * option parser; the env var is checked here so a malformed value fails loudly
 * instead of the server silently dropping it. `strict: false` is only for the
 * error path, which must be able to build a config for its message even when
 * this very check is what failed.
 */
function resolvePlaybook(flag: string | undefined, strict: boolean): string | undefined {
  if (flag) return flag;
  const fromEnv = process.env.BUSABASE_PLAYBOOK?.trim();
  if (!fromEnv) return undefined;
  if (!parsePlaybookRef(fromEnv)) {
    if (!strict) return undefined;
    throw new CliOutcomeError(
      "USAGE",
      `Invalid BUSABASE_PLAYBOOK "${fromEnv}": ${PLAYBOOK_FORMAT_HINT}.`,
    );
  }
  return fromEnv;
}

const parseTaskOption = (value: string): string => {
  const taskId = parseTaskId(value);
  if (!taskId) throw new InvalidArgumentError("expected a task id like `tsk…` from `tasks list`");
  return taskId;
};

const parsePlaybookOption = (value: string): string => {
  const trimmed = value.trim();
  if (!parsePlaybookRef(trimmed)) throw new InvalidArgumentError(PLAYBOOK_FORMAT_HINT);
  return trimmed;
};

/** Enough to ride out a rate limiter or a proxy blip; not enough to hide a real outage. */
const DEFAULT_RETRIES = 2;

/**
 * Config flags accepted anywhere on the line (`busabase-cli --output json bases list` and
 * `busabase-cli bases list --output json` both work): declared on the root program AND on every
 * leaf command, merged via `optsWithGlobals()` (leaf wins). No commander defaults here — a leaf
 * default would shadow a root-provided value, so defaults live in `resolveConfig` instead.
 */
const GLOBAL_LONG_FLAGS = new Set([
  "--base-url",
  "--api-key",
  "--space-id",
  "--output",
  "--profile",
  "--config",
  "--slim",
  "--retries",
  "--all",
  "--max-items",
  "--wait",
  "--wait-timeout",
  "--playbook",
  "--task",
]);

function addGlobalFlags(cmd: Command): Command {
  return cmd
    .option(
      "--base-url <url>",
      `server base URL (env BUSABASE_BASE_URL, default ${DEFAULT_BASE_URL})`,
    )
    .option("--api-key <token>", "bearer token for cloud hosts (env BUSABASE_API_KEY)")
    .option("--space-id <id>", "target Busabase space (env BUSABASE_SPACE_ID)")
    .option("--profile <name>", "account to use for this command (env BUSABASE_PROFILE)")
    .option("--config <path>", "read credentials from this file instead (env BUSABASE_CONFIG)")
    .addOption(
      new Option("--output <fmt>", "text | table | json (default text)").choices([
        "text",
        "table",
        "json",
      ]),
    )
    .option(
      "--slim",
      "drop hydrated parents (a record's full `base`, `createdByUser`, `headCommit`) and keep their ids",
    )
    .option(
      "--retries <n>",
      "extra attempts on 429 / 5xx / dropped connections (default 2, 0 disables)",
      parseNonNegativeInt,
    )
    .option("--all", "follow the cursor to the end and stream every row as NDJSON")
    .option("--max-items <n>", "stop --all after this many rows", parsePositiveInt)
    .option(
      "--wait",
      "after submitting a Change Request, block until a reviewer merges or rejects it",
    )
    .option("--wait-timeout <seconds>", "budget for --wait (default 300)", parsePositiveInt)
    .option(
      "--playbook <kind:nodeId[:key]>",
      "the playbook you are following (from `playbooks search`); recorded on the change request (env BUSABASE_PLAYBOOK)",
      parsePlaybookOption,
    )
    .option("--task <id>", TASK_DRAFT_HINT, parseTaskOption);
}

const parseNum = (value: string): number => {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new InvalidArgumentError("expected a number");
  return parsed;
};

const parsePositiveInt = (value: string): number => {
  const parsed = parseNum(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new InvalidArgumentError("expected a positive integer");
  }
  return parsed;
};

const parseNonNegativeInt = (value: string): number => {
  const parsed = parseNum(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new InvalidArgumentError("expected a non-negative integer");
  }
  return parsed;
};

const parseBoolean = (value: string): boolean => {
  if (value === "true") return true;
  if (value === "false") return false;
  throw new InvalidArgumentError("expected true or false");
};

const collectValues = (value: string, previous: string[] = []): string[] => [...previous, value];

function createAttachmentOptions(opts: OptionValues) {
  const maxFiles = opts.maxFiles as number | undefined;
  const maxFileSize = opts.maxFileSize as number | undefined;
  const allowedMimeTypes = opts.allowedMime as string[] | undefined;
  if (!maxFiles && !maxFileSize && (!allowedMimeTypes || allowedMimeTypes.length === 0)) {
    return undefined;
  }
  return {
    attachment: {
      ...(maxFiles ? { maxFiles } : {}),
      ...(maxFileSize ? { maxFileSize } : {}),
      ...(allowedMimeTypes && allowedMimeTypes.length > 0 ? { allowedMimeTypes } : {}),
    },
  };
}

function mergeFieldOptions(existing: unknown, attachmentOptions: unknown) {
  if (!attachmentOptions) return existing;
  if (!existing || typeof existing !== "object" || Array.isArray(existing))
    return attachmentOptions;
  return { ...existing, ...(attachmentOptions as Record<string, unknown>) };
}

/** `slug:name:type` specs (from repeatable `--field`) → contract field objects. */
function parseFieldSpecs(specs: string[]) {
  return specs.map((spec) => {
    const [slug, name, type] = spec.split(":");
    return {
      slug,
      name: name ?? slug,
      ...(type ? { type: type as FieldType } : {}),
    };
  });
}

function parseFieldDefinitions(opts: OptionValues): BaseFieldInput[] {
  const specs = (opts.field as string[] | undefined) ?? [];
  const fieldsJson = opts.fieldsJson as string | undefined;
  if (specs.length > 0 && fieldsJson) {
    throw new Error("Pass either --field or --fields-json, not both.");
  }
  if (fieldsJson) {
    const parsed = parseJsonValue(fieldsJson, "fields-json");
    if (!Array.isArray(parsed)) {
      throw new Error(
        '--fields-json must be a JSON array of field definitions. Example: [{"slug":"status","name":"Status","type":"select","options":{"choices":[{"id":"live","name":"Live"}]}}]',
      );
    }
    return parsed as BaseFieldInput[];
  }
  if (specs.length === 0) {
    throw new Error("Pass at least one --field or provide --fields-json @fields.json.");
  }
  return parseFieldSpecs(specs);
}

function parseJsonValue(raw: string, flagName: string): unknown {
  const text = raw.startsWith("@") ? readFileSync(raw.slice(1), "utf8") : raw;
  try {
    return JSON.parse(text);
  } catch (error) {
    const hint = raw.startsWith("@")
      ? `File ${raw.slice(1)} is not valid JSON.`
      : `Flag --${flagName} must be valid JSON. For complex values, write a file and pass --${flagName} @record.json.`;
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${hint}\n  JSON parse error: ${reason}`);
  }
}

/**
 * Render a validation error's per-issue detail as `path: message`.
 *
 * Load-bearing, not cosmetic: a schema that refuses a field explains WHY in the
 * issue message (e.g. "deleteMode: Invalid option: expected \"archive\"" — hard
 * delete after retention was never implemented). Without this the caller sees
 * only the generic envelope "Input validation failed" and is no better off than
 * when the field was silently dropped.
 */
function formatIssues(issues: unknown): string | undefined {
  const parsed = toIssues(issues);
  if (!parsed) return undefined;
  return parsed.map(({ path, message }) => (path ? `${path}: ${message}` : message)).join("; ");
}

/** Raw fetch for endpoints outside the typed contract (health / openapi / api passthrough). */
async function rawFetch(
  config: ResolvedConfig,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  const url = `${normalizeBaseUrl(config.baseUrl)}${path}`;
  const res = await (config.fetch ?? fetch)(url, {
    method: method.toUpperCase(),
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
      ...(config.spaceId ? { "x-busabase-space": config.spaceId } : {}),
      "x-busabase-channel": "cli",
      ...(config.playbook ? { [BUSABASE_PLAYBOOK_HEADER]: config.playbook } : {}),
      ...(config.task ? { [BUSABASE_TASK_HEADER]: config.task } : {}),
      ...(typeof config.headers === "object" ? config.headers : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new CliHttpError(res.status, res.statusText, text);
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function rawRequest(
  config: ResolvedConfig,
  method: string,
  path: string,
  body?: unknown,
): Promise<unknown> {
  return rawFetch(config, method, path, body);
}

/**
 * Where to PUT the bytes of an upload URL the server handed back.
 *
 * Cloud storage answers with a presigned absolute URL. Storage on local disk —
 * Busabase Desktop, `npx busabase server`, a self-hosted Docker image — answers
 * with the server's own upload relay as a path, `/api/storage/upload?key=…`,
 * which a browser resolves against the page. Resolve it against the server
 * this CLI talks to. busabase-sdk has the same function (`resolveUploadUrl`);
 * it is repeated here so this CLI keeps loading with an older SDK installed.
 */
const resolveUploadUrl = (config: ResolvedConfig, uploadUrl: string) =>
  uploadUrl.startsWith("/") && !uploadUrl.startsWith("//")
    ? new URL(uploadUrl, `${normalizeBaseUrl(config.baseUrl)}/`).toString()
    : uploadUrl;

async function uploadAsset(config: ResolvedConfig, opts: OptionValues) {
  const filePath = opts.file as string;
  const file = readFileSync(filePath);
  const fileName = (opts.fileName as string | undefined) ?? basename(filePath);
  const mimeType = (opts.mimeType as string | undefined) ?? guessMimeType(filePath);
  const context = (opts.context as string | undefined) ?? "record-field";
  const contentHash = `sha256:${createHash("sha256").update(file).digest("hex")}`;
  const requested = (await rawRequest(config, "POST", "/api/v1/assets/upload-urls", {
    fileName,
    mimeType,
    sizeBytes: file.byteLength,
    context,
    contentHash,
  })) as {
    assetId?: string;
    attachmentId?: string;
    duplicate?: boolean;
    publicUrl: string;
    storageKey: string;
    uploadUrl: string;
  };

  if (requested.duplicate) {
    const notice = uploadTextNotice({
      assetId: requested.assetId,
      fileName,
      mimeType,
      duplicate: true,
    });
    if (notice) console.error(notice);
    return {
      id: requested.assetId ?? requested.attachmentId,
      assetId: requested.assetId,
      attachmentId: requested.attachmentId,
      url: requested.publicUrl,
      fileName,
      mimeType,
      size: file.byteLength,
    };
  }

  const uploadResponse = await fetch(resolveUploadUrl(config, requested.uploadUrl), {
    body: new Uint8Array(file),
    headers: { "content-type": mimeType },
    method: "PUT",
  });
  if (!uploadResponse.ok) {
    const text = await uploadResponse.text();
    throw new Error(
      `Asset byte upload failed (${uploadResponse.status} ${uploadResponse.statusText})${text ? `: ${text}` : ""}`,
    );
  }

  const confirmed = (await rawRequest(config, "POST", "/api/v1/assets/confirmations", {
    storageKey: requested.storageKey,
    fileName,
    mimeType,
    sizeBytes: file.byteLength,
    context,
    contentHash,
  })) as { assetId?: string; attachmentId: string; publicUrl: string };

  const notice = uploadTextNotice({ assetId: confirmed.assetId, fileName, mimeType });
  if (notice) console.error(notice);
  return {
    id: confirmed.assetId ?? confirmed.attachmentId,
    assetId: confirmed.assetId,
    attachmentId: confirmed.attachmentId,
    url: confirmed.publicUrl,
    fileName,
    mimeType,
    size: file.byteLength,
  };
}

/** Mirrors the server's INLINE_TEXT_MAX_BYTES cap (1MB) — asset-texts-logic.ts. */
const INLINE_TEXT_MAX_BYTES = 1024 * 1024;

/**
 * Drive Grep Retrieval `putText` — one call for callers, picking inline vs
 * presigned by size (mirrors `Busabase.putText` in the SDK).
 */
async function putTextCommand(client: BusabaseClient, opts: OptionValues, config: ResolvedConfig) {
  const assetId = opts.assetId as string;
  const text = opts.file ? readFileSync(opts.file as string, "utf8") : (opts.text as string);
  if (opts.none) {
    return client.assets.putText({ assetId, none: true });
  }
  if (text === undefined) {
    throw new Error("Provide --text <string>, --file <path>, or --none.");
  }
  const sizeBytes = Buffer.byteLength(text, "utf8");
  if (sizeBytes <= INLINE_TEXT_MAX_BYTES) {
    return client.assets.putText({ assetId, text });
  }
  const upload = await client.assets.createTextUploadUrl({ assetId, sizeBytes });
  const uploadResponse = await fetch(resolveUploadUrl(config, upload.uploadUrl), {
    method: "PUT",
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: text,
  });
  if (!uploadResponse.ok) {
    const body = await uploadResponse.text();
    throw new Error(
      `Text byte upload failed (${uploadResponse.status} ${uploadResponse.statusText})${body ? `: ${body}` : ""}`,
    );
  }
  return client.assets.putText({ assetId, storageKey: upload.storageKey });
}

interface CliState {
  /** Last config a command resolved — lets `runCli` explain transport errors with the real target. */
  config?: ResolvedConfig;
  /**
   * Contract id of the endpoint the running command calls (`records.changeRequest`),
   * when it maps to exactly one. Set by the generated leaves; lets a `403` name the
   * permission level this specific call needed instead of giving generic advice.
   */
  procedureId?: string;
  /** Method + path of the last request sent — resolves the endpoint behind a task command. */
  lastRequest?: ObservedRequest;
  intendedMethod?: string;
}

type Handler = (
  client: BusabaseClient,
  opts: OptionValues,
  config: ResolvedConfig,
) => Promise<unknown>;

/** Wrap a leaf-command handler: resolve config, build the client, render the result. */
function runAction(
  state: CliState,
  handler: Handler,
  intendedMethod?: string,
  /** The handler does its own `--wait` (it waits for something other than a review). */
  behavior: { handlesWait?: boolean } = {},
) {
  return async (_opts: OptionValues, cmd: Command): Promise<void> => {
    const opts = cmd.optsWithGlobals();
    state.intendedMethod = intendedMethod ?? (opts.method as string | undefined);
    const config = resolveConfig(opts);
    const refreshedToken = await maybeAutoRefresh(config.baseUrl, config.apiKey);
    if (refreshedToken) config.apiKey = refreshedToken;
    state.config = config;
    assertCredentialNotExpired(config.apiKey);
    // Outermost wrapper, so an interception never reaches `withRetry` and can
    // never be mistaken for a transient failure worth repeating.
    const dryRun = Boolean(opts.dryRun);
    config.fetch = observeRequests(config.fetch ?? fetch, (seen) => {
      state.lastRequest = seen;
    });
    if (dryRun) config.fetch = dryRunFetch(config.fetch);
    const client = createBusabaseClient(config);
    try {
      if (opts.all) {
        await streamAllPages(client, opts, config, handler);
        return;
      }
      const result = await handler(client, opts, config);
      console.log(render(opts.slim ? slim(result) : result, config.output));
      if (dryRun) console.error(DRY_RUN_NO_WRITE_NOTE);
      if (opts.wait && !behavior.handlesWait) await awaitReview(client, opts, config, result);
    } catch (error) {
      if (!(error instanceof DryRunInterception)) throw error;
      // A suppressed write is a successful dry run, not a failed command: the
      // plan goes to stdout (it is the result the caller asked for) and the exit
      // code stays 0 so a script can branch on the real thing failing.
      console.log(
        config.output === "json"
          ? render({ dryRun: true, serverValidated: false, wouldSend: error.plan }, config.output)
          : renderDryRunPlan(error.plan),
      );
    }
  };
}

/** Default `--wait` budget: long enough for a reviewer who is at their desk. */
const DEFAULT_WAIT_SECONDS = 300;

/**
 * Block until the Change Request this command just filed is decided.
 *
 * The result is printed first, so a caller that times out still has the id it
 * needs to come back to. Exit codes carry the outcome (see `errors.ts`): merged
 * is success, rejected is a decision the caller must branch on, and a timeout is
 * neither — nothing was decided, so the write must NOT be retried.
 */
async function awaitReview(
  client: BusabaseClient,
  opts: OptionValues,
  config: ResolvedConfig,
  result: unknown,
): Promise<void> {
  const changeRequestId = findChangeRequestId(result);
  if (!changeRequestId) {
    console.error(
      "[busabase-cli] --wait: this command filed no Change Request; nothing to wait for.",
    );
    return;
  }
  const outcome = await waitForChangeRequest({
    changeRequestId,
    read: (id) => client.changeRequests.get({ changeRequestId: id }),
    timeoutMs: ((opts.waitTimeout as number | undefined) ?? DEFAULT_WAIT_SECONDS) * 1000,
    notify: (message) => console.error(message),
  });
  console.log(
    render(opts.slim ? slim(outcome.changeRequest) : outcome.changeRequest, config.output),
  );
  if (outcome.kind === "timeout") {
    throw new CliOutcomeError(
      "TIMEOUT",
      `--wait timed out: ${changeRequestId} is still ${outcome.status}. Nothing was decided — do NOT resubmit; poll it with \`busabase-cli change-requests get --change-request-id ${changeRequestId}\`.`,
    );
  }
  if (outcome.status !== "merged") {
    throw new CliOutcomeError(
      "REVIEW_REJECTED",
      `${changeRequestId} was ${outcome.status}, not merged.`,
    );
  }
}

/**
 * `--all` re-runs the same handler with a moving cursor. The handler reads its
 * input off `opts`, so advancing the page is a matter of setting `opts.cursor`
 * before each call rather than teaching every command a second code path.
 */
async function streamAllPages(
  client: BusabaseClient,
  opts: OptionValues,
  config: ResolvedConfig,
  handler: Handler,
): Promise<void> {
  // Whether this command can page at all is decided by what the first call
  // returns (see `readPage`), not by inspecting its flags: a command with no
  // cursor simply yields one page and stops.
  const rows = await paginateAll({
    fetchPage: async (cursor) => {
      opts.cursor = cursor;
      const result = await handler(client, opts, config);
      return opts.slim ? slim(result) : result;
    },
    limit: typeof opts.limit === "number" ? opts.limit : undefined,
    maxItems: typeof opts.maxItems === "number" ? opts.maxItems : undefined,
    write: (line) => console.log(line),
    notify: (message) => console.error(message),
  });
  if (rows === 0) console.error("[busabase-cli] no rows.");
}

type ArgHandler = (
  arg: string,
  client: BusabaseClient,
  opts: OptionValues,
  config: ResolvedConfig,
) => Promise<unknown>;

/**
 * {@link runAction} for a command with one positional argument. Commander passes
 * `(arg, opts, cmd)` to such an action, so the arity differs from a flags-only leaf.
 */
function runArgAction(state: CliState, handler: ArgHandler) {
  return async (arg: string, _opts: OptionValues, cmd: Command): Promise<void> => {
    const opts = cmd.optsWithGlobals();
    const config = resolveConfig(opts);
    const refreshedToken = await maybeAutoRefresh(config.baseUrl, config.apiKey);
    if (refreshedToken) config.apiKey = refreshedToken;
    state.config = config;
    assertCredentialNotExpired(config.apiKey);
    config.fetch = observeRequests(config.fetch ?? fetch, (seen) => {
      state.lastRequest = seen;
    });
    const client = createBusabaseClient(config);
    const result = await handler(arg, client, opts, config);
    console.log(render(opts.slim ? slim(result) : result, config.output));
  };
}

/**
 * A command that touches only the local filesystem.
 *
 * `runArgAction` resolves credentials and builds a client before it calls the
 * handler, which is right for everything that talks to a workspace — and wrong
 * for `index`, whose whole job is to read a checkout. A CI runner building the
 * catalog has no Busabase server and no key, and demanding one would make the
 * catalog impossible to build in exactly the place it is meant to be built.
 */
function runLocalArgAction(
  handler: (arg: string, opts: OptionValues, config: ResolvedConfig) => Promise<unknown>,
) {
  return async (arg: string, _opts: OptionValues, cmd: Command): Promise<void> => {
    const opts = cmd.optsWithGlobals();
    const config = resolveConfig(opts);
    const result = await handler(arg, opts, config);
    console.log(render(opts.slim ? slim(result) : result, config.output));
  };
}

export function pkgVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version?: string;
    };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

// ── OpenAPI-contract-driven command generation ───────────────────────────────
// The typed client already covers EVERY contract procedure; this walks the same
// `cloudContract` the client is built from and emits one commander leaf per
// procedure (`<group> <proc>`), deriving flags from each procedure's input Zod
// schema. So the CLI stays aligned with the full `/api/v1` surface with ZERO
// drift — a new contract endpoint becomes a CLI command for free. The curated
// hand-written commands above always win: a generated command is skipped when
// its group already has a same-named command, or when it is a nicer-named alias
// of a curated one (GENERATED_SKIP).

// `kebab`, `ContractProcedure` and the contract walk live in ./contract-catalog.js
// so the generated command tree and `busabase-cli schema` describe the same set of
// endpoints — two independent walkers would drift, and the drift only shows up when
// someone trusts the wrong one.

type GenFlagKind = "string" | "number" | "boolean" | "enum" | "json";
interface GenField {
  key: string;
  kind: GenFlagKind;
  required: boolean;
  choices?: string[];
  /** What the contract says about it, which MCP tools already show. */
  description?: string;
  /** This is the sole field and its JSON value IS the whole input, not a single property of it. */
  root?: boolean;
  /** Fixed by the command name (a union discriminator) — sent, but never a flag. */
  pinned?: string;
  /**
   * Required but nullable: `null` is a meaningful value (e.g. "clear the primary
   * domain"), sent with `--clear-<key>`. Passing neither stays a usage error so a
   * forgotten flag never sends `null` by accident.
   */
  nullable?: boolean;
}

/** Peel ZodOptional/ZodDefault/ZodNullable wrappers; a default or optional wrapper means not-required. */
// Zod v4's internal `.def` shape has no public types, so these introspection helpers use `any`.
function unwrapSchema(schema: any): { inner: any; optional: boolean; nullable: boolean } {
  let inner = schema;
  let optional = false;
  let nullable = false;
  for (let i = 0; i < 6 && inner?.def; i++) {
    const type = inner.def.type;
    if (type === "optional" || type === "default") {
      optional = true;
      inner = inner.def.innerType;
    } else if (type === "nullable") {
      nullable = true;
      inner = inner.def.innerType;
    } else break;
  }
  return { inner, optional, nullable };
}

/** Map an (unwrapped) Zod type to a CLI flag kind. Complex types (object/array/record/union) → JSON flag. */
function classifyKind(inner: any): { kind: GenFlagKind; choices?: string[] } {
  const type = inner?.def?.type;
  if (type === "string") return { kind: "string" };
  if (type === "number") return { kind: "number" };
  if (type === "boolean") return { kind: "boolean" };
  if (type === "literal") return { kind: "string" };
  if (type === "enum") {
    const choices = Array.isArray(inner.options)
      ? inner.options
      : Object.values(inner.def?.entries ?? {});
    // Fall back to a free-form string when the enum members can't be read.
    return choices.length ? { kind: "enum", choices: choices as string[] } : { kind: "string" };
  }
  return { kind: "json" };
}

/**
 * Derive the flag set for a procedure from its input object schema (empty when it takes no
 * input). A schema whose top level isn't a plain object — e.g. a discriminated union like the
 * webhook rule input (`WebhookRuleInputSchema`) — has no per-field shape to introspect, so this
 * falls back to a single `--input-json` flag for the whole payload instead of silently
 * generating a flag-less, unusable command.
 */
function inputFields(inputSchema: unknown): GenField[] {
  if (inputSchema === undefined) return [];
  const { inner } = unwrapSchema(inputSchema);
  const shape = objectShape(inner);
  if (!shape) {
    return [{ key: "input", kind: "json", required: true, root: true }];
  }
  return fieldsFromShape(shape);
}

/** The `shape` of an object schema, or undefined for any other type. */
function objectShape(inner: any): Record<string, any> | undefined {
  const shape = inner?.shape ?? (inner?.def?.type === "object" ? inner.def.shape : undefined);
  return shape && typeof shape === "object" ? (shape as Record<string, any>) : undefined;
}

function fieldsFromShape(shape: Record<string, any>): GenField[] {
  const fields: GenField[] = [];
  for (const [key, sub] of Object.entries(shape)) {
    const { inner: unwrapped, optional, nullable } = unwrapSchema(sub);
    const { kind, choices } = classifyKind(unwrapped);
    const description = sub.description ?? unwrapped?.description;
    const field: GenField = { key, kind, required: !optional, choices, description };
    if (!optional && nullable && kind !== "boolean" && kind !== "json") field.nullable = true;
    fields.push(field);
  }
  return fields;
}

export interface GenVariant {
  /** The discriminator value, e.g. "update" — also the command-name prefix. */
  value: string;
  /** Flags for this branch, with the discriminator itself removed (the command name pins it). */
  fields: GenField[];
}

/**
 * Expand a discriminated-union input into one command per branch.
 *
 * The contract collapses verb-per-endpoint groups into a single endpoint taking
 * `{ operation, ... }` (`records.changeRequest`, `bases.fieldChangeRequest`,
 * `views.changeRequest`). Without this, `inputFields` would see a non-object top
 * level and degrade the whole payload to one `--input-json` blob. Instead each
 * branch becomes its own leaf — `records update-change-request --record-id ...`,
 * exactly the command surface these endpoints had before they merged.
 *
 * Handles the union directly and wrapped in an intersection (`union.and({ baseId })`,
 * which is how a path param is added on top of the union).
 */
function unionVariants(inputSchema: unknown, discriminator = "operation"): GenVariant[] | null {
  if (inputSchema === undefined) return null;
  const { inner } = unwrapSchema(inputSchema);

  // `union.and(object)` — collect the extra object's fields to merge into every branch.
  let unionNode = inner;
  let extraShape: Record<string, any> = {};
  if (inner?.def?.type === "intersection") {
    for (const side of [inner.def.left, inner.def.right]) {
      const { inner: sideInner } = unwrapSchema(side);
      const shape = objectShape(sideInner);
      if (shape) extraShape = { ...extraShape, ...shape };
      else unionNode = sideInner;
    }
  }

  const options = unionNode?.def?.options ?? unionNode?.options;
  if (!Array.isArray(options) || options.length === 0) return null;

  const variants: GenVariant[] = [];
  for (const option of options) {
    const { inner: optionInner } = unwrapSchema(option);
    const shape = objectShape(optionInner);
    if (!shape) return null;
    const { inner: discInner } = unwrapSchema(shape[discriminator]);
    const value = discInner?.def?.values?.[0] ?? discInner?.def?.value;
    if (typeof value !== "string") return null;
    const { [discriminator]: _pinned, ...rest } = shape;
    variants.push({ value, fields: fieldsFromShape({ ...rest, ...extraShape }) });
  }
  return variants;
}

/**
 * Words of an identifier, however it was spelled: `changeRequests` + `reviewMany`
 * and `change_requests_review_many` both reduce to
 * `change requests review many`. Lets the CLI compare its own generated command
 * paths against the MCP tool names in {@link TASK_SUPERSEDED_MCP_TOOLS} without
 * either side having to know how the other spells things.
 */
const identifierWords = (parts: readonly string[]): string =>
  parts
    .flatMap((part) => part.split(/[_\-\s]+/))
    .flatMap((part) => part.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" "))
    .filter(Boolean)
    .map((word) => word.toLowerCase())
    .join(" ");

/**
 * Endpoint commands a curated task command already covers.
 *
 * The MCP adapter has always dropped these so "a catalog carries one way to do
 * each job rather than two" — and then the CLI published BOTH spellings, which
 * is a third of a 30 KB help screen an agent reads to orient itself. Same list,
 * same reason, one more consumer.
 *
 * Hidden, never removed: every one of them still runs, so no existing script
 * breaks, and `--help-all` prints them.
 */
const SUPERSEDED_COMMAND_PATHS = new Set(
  TASK_SUPERSEDED_MCP_TOOLS.map((tool) => identifierWords([tool])),
);

/**
 * Procedures a curated command already exposes under a DIFFERENT name (so the
 * name-collision guard wouldn't catch them). Keyed `group.procKey`.
 */
const GENERATED_SKIP = new Set<string>([
  "search", // top-level `search`
  // Both served by the top-level `guide [topic]`, which prints the markdown as
  // markdown instead of as one escaped table cell.
  "guides.list",
  "guides.read",
  "auth.verify", // `whoami`
  "records.search", // `records by-field-text`
  "records.listChangeRequests", // `records change-requests`
  // The record-layouts tasks provide one vocabulary for the CLI and MCP.
  // Their --config-json flag also avoids the global --config credentials flag.
  "bases.listRecordLayouts",
  "bases.getRecordLayout",
  "bases.createRecordLayoutChangeRequest",
  "bases.updateRecordLayoutChangeRequest",
  "bases.deleteRecordLayoutChangeRequest",
  "bases.restoreRecordLayoutChangeRequest",
  // The `/file-trees` group is exposed by the task layer as `nodes
  // list-file-trees` / `get-file-tree` / `files` / `read-file` /
  // `files-change-request`, each taking `--kind` (see tasks/file-tree.ts).
  // `fileTrees.list`/`fileTrees.get` are absent because the procedures are: the
  // two tasks that used to call them now call `nodes.list({ types })` /
  // `nodes.get`, so there is nothing left for the generator to skip.
  "fileTrees.create",
  "fileTrees.listFiles",
  "fileTrees.readFile",
  "fileTrees.createChangeRequest",
  // `nodes get` is the curated `docs|files|folders get` facade's underlying
  // route, but it stays generated too: it is the ONE command that reads a node
  // of any type without knowing the type first, which is the whole point of the
  // consolidation.
]);

/** Routes that change nothing — they run for real under `--dry-run`, so no flag is offered. */
const READ_ROUTE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * What only somebody at a terminal has to know, such as that a second command does nearly the
 * same. Here and not in the route descriptions, which MCP also shows.
 */
const SEE_ALSO: Record<string, string> = {
  "comments.create":
    'Keep a text with a table or a code block in a file and pass --body "$(cat comment.md)": typed between double quotes, the shell would run what stands between backticks.',
  "spaces.create":
    "Next: `space-settings set-join-link --enabled --space-id <id>` lets people join at the returned `joinAddress`. Ask the user first.",
  "spaceSettings.setJoinLink":
    "See also: `members create-invite-link` makes a separate link with its own role, expiry and number of uses.",
  "members.createInviteLink":
    "See also: `space-settings set-join-link` turns on the space's one fixed address, which ends in `/join` and is easier to say aloud or print. It needs a `manage` key, and people wait for approval by default.",
};

/** Walk `cloudContract` and register a leaf command per procedure not already covered by hand. */
function registerGeneratedCommands(program: Command, state: CliState): void {
  const getGroup = (displayName: string, tag?: string): Command =>
    program.commands.find((c) => c.name() === displayName) ??
    program.command(displayName).description(tag ?? `${displayName} endpoints`);

  const addLeaf = (
    parent: Command,
    navPath: string[],
    procKey: string,
    proc: ContractProcedure,
  ) => {
    const { route, inputSchema } = proc["~orpc"];
    // navPath[0] locates the top-level group (e.g. "nodes"); any deeper segments
    // (e.g. "principals" in nodes.principals.list) are folded into the leaf's own
    // name instead of a second command level, so `nodes.principals.list` becomes
    // `busabase-cli nodes principals-list`, not a third-level subcommand.
    const baseName = [...navPath.slice(1), procKey].map(kebab).join("-");

    // A discriminated-union input becomes one leaf per branch (see unionVariants),
    // so a merged verb-per-operation endpoint keeps its per-verb command surface.
    const variants = unionVariants(inputSchema);
    if (variants) {
      for (const variant of variants) {
        addOneLeaf(
          parent,
          navPath,
          procKey,
          proc,
          `${kebab(variant.value)}-${baseName}`,
          [
            { key: "operation", kind: "string", required: true, pinned: variant.value },
            ...variant.fields,
          ],
          // The shared summary describes the merged endpoint; say which branch this is.
          `${route.summary ?? baseName} — operation "${variant.value}"`,
        );
      }
      return;
    }
    addOneLeaf(parent, navPath, procKey, proc, baseName, inputFields(inputSchema));
  };

  const addOneLeaf = (
    parent: Command,
    navPath: string[],
    procKey: string,
    proc: ContractProcedure,
    name: string,
    fields: GenField[],
    description?: string,
  ) => {
    const { route } = proc["~orpc"];
    // Curated command (or dup) wins. Aliases count: a task that renamed a command
    // keeps the old spelling as an alias, and commander throws outright if the
    // generated fallback then tries to register that same name.
    if (parent.commands.some((c) => c.name() === name || c.aliases().includes(name))) return;
    const superseded = SUPERSEDED_COMMAND_PATHS.has(identifierWords([parent.name(), name]));
    const leaf = parent
      .command(name, superseded ? { hidden: true } : undefined)
      .description(description ?? route.summary ?? `${route.method} ${route.path}`);
    // `rows` already owns --rows-json for an array. Its new opaque string
    // sibling `rowsJson` must not register the same flag and break CLI startup.
    const opaqueJsonFields = new Set(
      fields
        .filter(
          (field) =>
            field.kind === "string" &&
            fields.some((sibling) => sibling.kind === "json" && `${sibling.key}Json` === field.key),
        )
        .map((field) => field.key),
    );
    const optionKey = (field: GenField) =>
      field.kind === "json"
        ? `${field.key}Json`
        : opaqueJsonFields.has(field.key)
          ? `opaque${field.key[0].toUpperCase()}${field.key.slice(1)}`
          : field.key;
    for (const f of fields) {
      // Pinned by the command name (the union discriminator) — no flag for it.
      if (f.pinned !== undefined) continue;
      const about = f.description ?? f.key;
      const flag = `--${opaqueJsonFields.has(f.key) ? "opaque-" : ""}${kebab(f.key)}`;
      // A body field named like a global flag (e.g. spaceId) is served by the global flag/header.
      if (GLOBAL_LONG_FLAGS.has(flag)) continue;
      if (f.nullable) {
        const opt = new Option(`${flag} <value>`, `${about} (or --clear-${kebab(f.key)})`);
        if (f.kind === "enum") opt.choices(f.choices ?? []);
        if (f.kind === "number") opt.argParser(parseNum);
        leaf.addOption(opt);
        leaf.option(`--clear-${kebab(f.key)}`, `send ${f.key}: null`);
        continue;
      }
      if (f.kind === "boolean") {
        leaf.option(flag, f.description ?? `${f.key} (boolean)`);
        // Without a negative form a boolean could only ever be sent as true
        // (e.g. `app-users put-settings` could not turn sign-in off).
        leaf.option(`--no-${flag.slice(2)}`, `send ${f.key}: false`);
      } else if (f.kind === "json") {
        const jsonFlag = `${flag}-json <json|@file>`;
        const desc = `${f.description ?? `${f.key} as JSON`}${f.required ? "" : " (optional)"}`;
        if (f.required) leaf.requiredOption(jsonFlag, desc);
        else leaf.option(jsonFlag, desc);
      } else if (f.kind === "enum") {
        const opt = new Option(`${flag} <value>`, about).choices(f.choices ?? []);
        if (f.required) opt.makeOptionMandatory();
        leaf.addOption(opt);
      } else if (f.kind === "number") {
        const label = `${flag} <value>`;
        const desc = `${about}${f.required ? "" : " (optional)"}`;
        if (f.required) leaf.requiredOption(label, desc, parseNum);
        else leaf.option(label, desc, parseNum);
      } else {
        const label = `${flag} <value>`;
        const desc = `${about}${f.required ? "" : " (optional)"}`;
        if (f.required) leaf.requiredOption(label, desc);
        else leaf.option(label, desc);
      }
    }
    addGlobalFlags(leaf);
    // Only where it means something: a GET changes nothing, so offering to
    // suppress its write would advertise a guarantee with no content.
    if (!READ_ROUTE_METHODS.has(route.method.toUpperCase())) {
      leaf.option("--dry-run", "print the request this would send and send nothing");
    }
    const procedureId = [...navPath, procKey].join(".");
    // What to know before running it (who gets an email, what needs the user's yes).
    // An agent that has only this CLI reads it here or nowhere.
    if (route.description) leaf.addHelpText("after", `\n${route.description}`);
    leaf.addHelpText(
      "after",
      `\nOpenAPI: ${route.method} ${route.path}\nRequires Agent key level: ${requiredLevelFor(procedureId).level}`,
    );
    if (SEE_ALSO[procedureId]) leaf.addHelpText("after", `\n${SEE_ALSO[procedureId]}`);
    if (procedureId === "nodes.updateMetadata") {
      leaf.addHelpText(
        "after",
        '\nExample: busabase-cli nodes update-metadata --node-id nod_123 --metadata-json \'{"sourceSnapshotSha256":"<snapshot>","automaticSync":false}\'\nThe metadata JSON is a flat field object; do not wrap it in {"metadata": ...}.',
      );
    }
    if (procedureId === "assets.get") {
      leaf.addHelpText(
        "after",
        "\nReturns { asset, usages }: the file is under `asset` and its id is `asset.id`. `assets upload` prints the file on its own, with that id as `assetId`.",
      );
    }
    leaf.action(
      runAction(
        state,
        async (client, opts) => {
          // Recorded before the call so a 403 can name this endpoint's required level.
          state.procedureId = procedureId;
          let input: unknown = {};
          for (const f of fields) {
            if (f.pinned !== undefined) {
              (input as Record<string, unknown>)[f.key] = f.pinned;
              continue;
            }
            if (GLOBAL_LONG_FLAGS.has(`--${kebab(f.key)}`)) continue;
            const optKey = optionKey(f);
            const value = (opts as Record<string, unknown>)[optKey];
            if (f.nullable) {
              const clearFlag = `--clear-${kebab(f.key)}`;
              const clearKey = `clear${f.key[0].toUpperCase()}${f.key.slice(1)}`;
              const clear = Boolean((opts as Record<string, unknown>)[clearKey]);
              if (clear === (value !== undefined)) {
                throw new CliOutcomeError(
                  "USAGE",
                  `Pass exactly one of --${kebab(f.key)} <value> or ${clearFlag}.`,
                );
              }
              (input as Record<string, unknown>)[f.key] = clear ? null : value;
              continue;
            }
            if (value === undefined) continue;
            const parsed =
              f.kind === "json" ? parseJsonValue(value as string, `${kebab(f.key)}-json`) : value;
            if (f.root) input = parsed;
            else (input as Record<string, unknown>)[f.key] = parsed;
          }
          // The oRPC client is a Proxy: `.call`/`.bind` are intercepted as route
          // segments, so the method must be invoked directly (target[procKey](input)).
          // Dynamic navigation of the typed client requires `any`.
          let target: any = client;
          for (const segment of navPath) target = target[segment];
          const call = fields.length > 0 ? target[procKey](input) : target[procKey]();
          if (procedureId === "tasks.list") return assertFoundByDay(input as object, await call);
          if (procedureId !== "members.createInviteLink") return call;
          const link: MemberInviteLink = await call;
          const notice = inviteLinkNotice(link);
          if (notice) console.error(notice);
          return link;
        },
        route.method,
      ),
    );
  };

  for (const { id, navPath, key, proc } of contractProcedures()) {
    if (GENERATED_SKIP.has(id)) continue;
    // navPath[0] is always the top-level group; any deeper segments (nested
    // contract groups, e.g. nodes.principals.list) are folded into the leaf
    // name by addLeaf rather than becoming a third command level.
    const parent = navPath.length
      ? getGroup(kebab(navPath[0]), proc["~orpc"].route.tags?.[0])
      : program;
    addLeaf(parent, navPath, key, proc);
  }
}

/**
 * Per-command flag signature derived from the actual option definitions, e.g.
 * `--slug <slug> --name <name> [--description <text>]`. Used for both the root command
 * tree and each leaf's usage line, so help can never drift from the real surface.
 * `requiredOnly` keeps what a call cannot go without and writes the rest as `[…]`:
 * optional flags were most of the index, and each command's own `--help` explains them.
 */
function flagSignature(cmd: Command, requiredOnly = false): string {
  const parts: string[] = [];
  let optional = false;
  for (const option of cmd.options) {
    if (option.name() === "help" || GLOBAL_LONG_FLAGS.has(option.long ?? "")) continue;
    if (option.mandatory) parts.push(option.flags);
    else if (requiredOnly) optional = true;
    else parts.push(`[${option.flags}]`);
  }
  if (optional) parts.push("[…]");
  return parts.join(" ");
}

/**
 * Commander records `command(name, { hidden })` and `{ noHelp }` on `_hidden`;
 * this read `_noHelp`, which commander never sets, so it always answered false
 * and nothing was ever actually hidden from the root help.
 */
const isHelpHidden = (cmd: Command): boolean =>
  Boolean((cmd as { _hidden?: boolean; _noHelp?: boolean })._hidden) ||
  Boolean((cmd as { _noHelp?: boolean })._noHelp);

/**
 * Set for the duration of a `--help-all` render. A module-level flag rather than
 * a parameter because commander calls the help hook itself, with no way to
 * thread an argument through.
 */
let showAllCommands = false;

/**
 * Root help "Commands:" section: one entry per leaf (the flat commander listing would
 * only show group names). Generated from the command tree, never hand-written. The
 * index leaves out the commands in `help-index.ts` and all optional flags; `--help-all`
 * prints both.
 */
function commandsSection(program: Command, showAll = false): string {
  const lines: string[] = ["Commands:"];
  const skip = (cmd: Command, group?: string) =>
    cmd.name() === "help" ||
    (!showAll &&
      (isHelpHidden(cmd) || isLeftOutOfIndex([group, cmd.name()].filter(Boolean).join(" "))));
  const entry = (prefix: string, cmd: Command) => {
    const sig = [prefix, flagSignature(cmd, !showAll)].filter(Boolean).join(" ");
    const desc = cmd.description();
    if (!desc) return `  ${sig}`;
    if (sig.length <= 40) return `  ${sig.padEnd(42)}${desc}`;
    return `  ${sig}\n${" ".repeat(44)}${desc}`;
  };
  for (const cmd of program.commands) {
    if (skip(cmd)) continue;
    const leaves = cmd.commands.filter((leaf) => !skip(leaf, cmd.name()));
    if (leaves.length > 0) {
      lines.push("");
      // A group is normally just a namespace, so only its leaves are worth listing.
      // `skill` is both: it prints a document on its own AND owns `skill install`.
      // Declaring its own positional argument is what distinguishes the two, and
      // without this the runnable parent would be missing from the index entirely.
      if (cmd.registeredArguments.length > 0) lines.push(entry(cmd.name(), cmd));
      for (const leaf of leaves) lines.push(entry(`${cmd.name()} ${leaf.name()}`, leaf));
    } else if (cmd.commands.length === 0 || cmd.registeredArguments.length > 0) {
      // A group whose every leaf is left out is not itself runnable — printing it
      // as a leaf would advertise a command that does nothing. Unless it takes its
      // own argument, like `install <source>`, which runs without any leaf.
      lines.push(entry(cmd.name(), cmd));
    }
  }
  return lines.join("\n");
}

const HELP_FOOTER = `
Any task: first run \`busabase-cli playbooks search --query "…"\` (2–5 phrasings of
what the user wants) to find the skill or custom prompt this space already defines
for it, then \`playbooks get\` the one that fits and follow it.

Another person in it? Send it here (they are notified), not as a text to paste:
\`comments create\` with --mentions-json to tell, ask or answer, \`tasks create\` to
give work, \`personal-tasks create\` to remind your user. \`waiting list\`: what
waits. \`tasks list --from <day> --to <day>\`: its tasks.

Config is read from flags, then env vars, then ~/.busabase/.env (auto-loaded — no
need to source it). An exported env var overrides the file.

Several accounts: \`login --profile <name>\` adds one, \`auth status\` lists them,
\`auth switch\` changes which is active. Several spaces on one account (the norm on
Cloud): \`space list\` / \`space use\`.

New here? \`busabase-cli guide\` is the operating manual — read \`workspace\` before
proposing changes. No server yet, or this CLI is all you have? \`skill\` prints the
same manual straight from the binary, \`skill setup\` prints the onboarding doc, and
\`skill install\` drops it into your agent's skills directory.

This list is the short one: \`<command> --help\` explains a command and its optional
flags ([…] above). \`skills\`, \`drives\`, \`airapps\`, \`docs\` and \`folders\` also have
their own \`create\`, \`get\`, \`files\`, \`read-file\`: the \`nodes\` commands with the type
filled in. \`--help-all\` prints every command with every flag.

Docs: https://busabase.com/docs · Troubleshooting: ${DOCS_TROUBLESHOOTING}`;

/**
 * Gather every doctor finding.
 *
 * Each probe is individually guarded: the whole point of this command is to work
 * when the environment does not, so a thrown error anywhere must become a
 * finding rather than kill the report. Nothing in here is allowed to reject.
 */
async function collectDoctorChecks(
  config: ResolvedConfig,
  opts: OptionValues,
): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];
  const home = homedir();
  const add = (check: DoctorCheck) => checks.push(check);

  // Probe once, never retry. Every other command retries because it wants to
  // succeed; doctor wants to *report*, and "unreachable" is a valid answer it is
  // being asked for. Retrying would spend seconds and three lines of "retrying
  // in 1s" noise to arrive at the same finding.
  const probe: ResolvedConfig = { ...config, retries: 0, fetch: withRetry(fetch, { retries: 0 }) };

  // ── Config files ───────────────────────────────────────────────────────────
  const envFile = inspectEnvFile(dotEnvPath());
  add({
    id: "config.env",
    label: "Credential file",
    probe: "local",
    state:
      envFile.state === "present"
        ? "ok"
        : envFile.state === "unreadable"
          ? "fail"
          : ("warn" as const),
    detail:
      envFile.state === "present"
        ? `${envFile.path} (${envFile.keys.length} keys)`
        : envFile.state === "empty"
          ? `${envFile.path} exists but holds no settings`
          : envFile.state === "unreadable"
            ? `${envFile.path} exists but could not be read — ${envFile.error}`
            : `${envFile.path} does not exist`,
    ...(envFile.state === "present" ? {} : { fix: "busabase-cli login" }),
  });

  const configFile = inspectJsonFile(configJsonPath());
  add({
    id: "config.json",
    label: "Settings file",
    probe: "local",
    state: configFile.state === "unreadable" ? "fail" : "ok",
    detail:
      configFile.state === "unreadable"
        ? `${configFile.path} is not valid JSON — ${configFile.error}`
        : configFile.state === "missing"
          ? "none — defaults apply (this is normal)"
          : `${configFile.path} (${configFile.keys.join(", ")})`,
    ...(configFile.state === "unreadable"
      ? { fix: `Repair or delete ${configFile.path}, then run \`busabase-cli auth status\`` }
      : {}),
  });

  add({
    id: "config.profile",
    label: "Account",
    probe: "local",
    state: "ok",
    detail: isMultiProfile()
      ? `${currentProfileName()} (of ${listProfileNames().length} in ${profilesDir()})`
      : `${currentProfileName()} — single account`,
  });

  // Where each setting actually came from. Precedence is flag > env > file >
  // default (see resolveConfig); showing the winning layer is what turns "why is
  // it pointing at the wrong server" from a mystery into one line.
  add({
    id: "config.baseUrl",
    label: "Base URL",
    probe: "local",
    state: "ok",
    detail: `${config.baseUrl}  (from ${config.envPrefix && opts.baseUrl === undefined ? `$${config.envPrefix}_BASE_URL` : settingOrigin(opts.baseUrl, "BUSABASE_BASE_URL", envFile.keys)})`,
  });

  const envNotes = envOverrideNotes();
  add({
    id: "config.envOverrides",
    label: "Env overrides",
    probe: "local",
    state: envNotes.length > 0 ? "warn" : "ok",
    detail: envNotes.length > 0 ? envNotes.join(" / ") : "none — files are in charge",
    ...(envNotes.length > 0
      ? { fix: "Unset those variables if you meant to use the stored account" }
      : {}),
  });

  // ── Server ─────────────────────────────────────────────────────────────────
  let health: Record<string, unknown> | null = null;
  let healthError = "";
  try {
    const body = await rawFetch(probe, "GET", "/api/health");
    health = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch (error) {
    healthError = (error as Error).message;
  }
  add({
    id: "server.reachable",
    label: "Server",
    probe: "live",
    state: health ? "ok" : "fail",
    detail: health
      ? `${config.baseUrl} answered /api/health`
      : `${config.baseUrl} — ${healthError}`,
    ...(health ? {} : { fix: "Check the URL, your network, or start the server" }),
  });

  const edition = inferEdition({ baseUrl: config.baseUrl, health, isLocalHost });
  add({
    id: "server.edition",
    label: "Edition",
    probe: edition.declared ? "live" : "inferred",
    state: edition.edition === "unknown" ? "n-a" : "ok",
    detail: `${edition.edition} — ${edition.because}`,
  });

  // Only "the CLI is behind" is a finding. A CLI newer than the server is normal on
  // Cloud, whose reported version is its last release-note label (see update-check.ts).
  const serverAhead =
    edition.serverVersion !== undefined &&
    (compareVersions(edition.serverVersion, pkgVersion()) ?? 0) > 0;
  add({
    id: "server.version",
    label: "Server version",
    probe: edition.serverVersion ? "live" : "skipped",
    state: !edition.serverVersion ? "n-a" : serverAhead ? "warn" : "ok",
    detail: edition.serverVersion
      ? serverAhead
        ? `${edition.serverVersion} — newer than this busabase-cli ${pkgVersion()}; commands it added are missing here`
        : `${edition.serverVersion} (this busabase-cli: ${pkgVersion()})`
      : health
        ? "not reported — older open-source and Desktop servers do not put a version in /api/health"
        : "unknown — the server did not answer",
    ...(serverAhead ? { fix: "npm install -g busabase-cli@latest" } : {}),
  });

  // ── Credential ─────────────────────────────────────────────────────────────
  // Deliberately two findings. A stored key is a fact about this disk; whether
  // the server still honours it is a different question, and reporting the first
  // as if it answered the second is the exact lie this command exists to avoid.
  let auth: Awaited<ReturnType<BusabaseClient["auth"]["verify"]>> | null = null;
  let authError = "";
  try {
    auth = await createBusabaseClient(probe).auth.verify();
  } catch (error) {
    authError = (error as Error).message;
  }
  // Reported after the live check so the advice can account for it: an env var
  // can supply a perfectly good credential while nothing is stored on disk, and
  // telling that user to run `login` would be answering a question they did not
  // ask. Still surfaced, because "works today, gone when the shell closes" is
  // exactly the state someone debugging tomorrow needs to know about.
  const profiles = collectProfileStatus();
  const stored = profiles.find((p) => p.active) ?? profiles[0];
  const nothingStored = !stored || stored.credential === "none";
  add({
    id: "credential.stored",
    label: "Credential (stored)",
    probe: "local",
    state: nothingStored && !auth ? "warn" : nothingStored ? "n-a" : "ok",
    detail: !nothingStored
      ? describeCredential(stored)
      : auth
        ? "nothing on disk — the credential in use came from the environment, so it disappears with this shell"
        : "none stored",
    ...(nothingStored && !auth ? { fix: "busabase-cli login" } : {}),
  });

  add({
    id: "credential.accepted",
    label: "Credential (live)",
    probe: auth ? "live" : health ? "live" : "skipped",
    state: auth ? "ok" : health ? "fail" : "n-a",
    detail: auth
      ? `accepted as ${auth.user?.email ?? auth.user?.id ?? "this user"}`
      : health
        ? `rejected — ${authError}`
        : "not checked — the server is unreachable",
    ...(!auth && health ? { fix: "busabase-cli login" } : {}),
  });

  // ── Space ──────────────────────────────────────────────────────────────────
  const spaces = auth ? collectSpaces(auth, config.spaceId) : [];
  const activeSpace = spaces.find((s) => s.active);
  add({
    id: "space.target",
    label: "Target space",
    probe: auth ? "live" : "skipped",
    state: !auth ? "n-a" : activeSpace ? "ok" : "warn",
    detail: !auth
      ? "not checked — the credential was not accepted"
      : activeSpace
        ? `${activeSpace.name} (${activeSpace.id}) of ${spaces.length} visible`
        : `no space matches ${config.spaceId ?? "(none configured)"} among ${spaces.length} visible`,
    ...(auth && !activeSpace ? { fix: "busabase-cli space use <id>" } : {}),
  });

  // ── Agent surfaces ─────────────────────────────────────────────────────────
  const skill = detectInstalledSkill({ cwd: process.cwd(), home, exists: existsSync });
  add({
    id: "agent.skill",
    label: "Agent skill",
    probe: "local",
    state: skill.found ? "ok" : "warn",
    detail: skill.found
      ? `${skill.paths.join(", ")} (version unknown — SKILL.md carries no version field)`
      : "not installed in any known skills directory",
    ...(skill.found ? {} : { fix: "busabase-cli skill install" }),
  });

  const skillUpdates = await describeSkillUpdates();
  add({
    id: "agent.skill-updates",
    label: "Skill updates",
    probe: "local",
    state: skillUpdates.state,
    detail: skillUpdates.detail,
    ...(skillUpdates.fix ? { fix: skillUpdates.fix } : {}),
  });

  const mcp = detectMcpConfig({ cwd: process.cwd(), home, inspect: inspectJsonFile });
  add({
    id: "agent.mcp",
    label: "MCP",
    probe: "local",
    state: mcp.broken.length > 0 ? "warn" : mcp.found ? "ok" : "n-a",
    detail:
      mcp.broken.length > 0
        ? `unreadable: ${mcp.broken.map((b) => `${b.path} (${b.error})`).join(", ")}`
        : mcp.found
          ? `configured in ${mcp.paths.join(", ")}`
          : `not found in ${mcp.searched.join(" or ")} — other agent hosts keep this elsewhere and are not searched`,
  });

  // ── This CLI ───────────────────────────────────────────────────────────────
  let updateNotice: string | null = null;
  let updateChecked = true;
  try {
    updateNotice = await checkForUpdate("busabase-cli", pkgVersion(), { interactiveOnly: false });
    // `checkForUpdate` opts out silently on CI or the opt-out env var. Reporting
    // "up to date" when nothing was asked would be the same
    // not-checked-reads-as-passing failure this command is built to avoid, so
    // distinguish the two by the conditions it opts out on.
    updateChecked = !updateChecksDisabled({ interactiveOnly: false });
  } catch {
    updateChecked = false;
  }
  add({
    id: "cli.version",
    label: "CLI version",
    probe: updateChecked ? "live" : "skipped",
    state: !updateChecked ? "n-a" : updateNotice ? "warn" : "ok",
    detail: !updateChecked
      ? `${pkgVersion()} — newer-version check skipped (CI or BUSABASE_NO_UPDATE_CHECK)`
      : updateNotice
        ? updateNotice.replace(/\n/g, " ")
        : `${pkgVersion()} is the latest`,
    ...(updateChecked && updateNotice ? { fix: "npm install -g busabase-cli@latest" } : {}),
  });

  return checks;
}

/** Which layer of the precedence chain supplied a value — flag, env, file, or default. */
function settingOrigin(flag: unknown, envKey: string, fileKeys: string[]): string {
  if (flag !== undefined) return "--flag";
  if (process.env[envKey]) return `$${envKey}`;
  if (fileKeys.includes(envKey)) return "credential file";
  return "built-in default";
}

function registerDoctorCommand(program: Command, state: CliState): void {
  addGlobalFlags(program.command("doctor"))
    .description("Check whether this machine can reach Busabase — and say what is wrong if not")
    .addHelpText(
      "after",
      `
Run this first when something does not work. It reports every part of the setup
in one pass and never stops early: no config, no credential, no network, no
server — you still get the full list, with the broken lines marked.

Every line says how it was learned, because the difference matters:
  [read locally]              from this machine's disk — says nothing about the server
  [checked against the server] a real request came back
  [inferred]                  a good guess from an indirect signal, spelled out
  [not checked]               shown as \`–\`, never as a pass

Exit code is non-zero only when something actually failed; warnings do not fail
the command, so a script can gate on it.

Not covered by this command:
${DOCTOR_BLIND_SPOTS.map((gap) => `  - ${gap}`).join("\n")}

Different from its neighbours: \`health\` pings only the server, \`auth status\`
reads only local files, \`whoami\` needs a working credential to say anything,
and \`check\` is a linter for template packages on disk — not this machine.`,
    )
    .action(async (_opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts);
      state.config = config;
      const checks = await collectDoctorChecks(config, opts);
      const report = { checks, summary: summarize(checks) };
      console.log(config.output === "json" ? render(report, config.output) : renderDoctor(report));
      // Set the code rather than throwing: the report IS the output, and an
      // error envelope printed after it would bury the thing the user came for.
      if (hasFailure(checks)) process.exitCode = EXIT_CODES.ERROR;
    });
}

/**
 * The space a `skill space` / `space overview` run is about (resolved like `space use`
 * when a selector is given, else whatever this invocation targets), and a client
 * pointed at it. One `auth.verify` for the name and slug.
 */
async function resolveTargetSpace(
  client: BusabaseClient,
  config: ResolvedConfig,
  selector?: string,
): Promise<{ space: SpaceIndexSpace; client: BusabaseClient }> {
  const auth = await client.auth.verify();
  const chosen = selector ? findSpace(collectSpaces(auth, config.spaceId), selector) : auth.space;
  if (!chosen) throw new CliOutcomeError("USAGE", "This credential does not resolve to a space.");
  // A different space needs its own space header; the client is otherwise identical.
  const target =
    chosen.id === auth.space?.id ? client : createBusabaseClient({ ...config, spaceId: chosen.id });
  return { space: { id: chosen.id, name: chosen.name, slug: chosen.slug ?? null }, client: target };
}

/**
 * What a space skill reads before it works: the space's rules and its Bases, folders,
 * apps, skills, workflows and forms — one flat, ACL-filtered `nodes.list`, so a
 * member's overview never names a Base they cannot open. Space instructions are
 * optional: a server without the route has none.
 */
async function loadSpaceOverview(
  client: BusabaseClient,
): Promise<{ nodes: SpaceIndexNode[]; instructions: string | null }> {
  const [nodes, instructions] = await Promise.all([
    client.nodes.list({ types: [...SPACE_INDEX_NODE_TYPES] }),
    client.spaceInstructions.get().then(
      (vo) => vo.body,
      (error: unknown) => {
        if (isRouteMissing(error)) return null;
        throw error;
      },
    ),
  ]);
  return { nodes: selectIndexNodes(nodes), instructions: instructions || null };
}

const spaceSkillEnv = () => ({ cwd: process.cwd(), home: homedir(), fs: nodeSpaceIndexFs });

/**
 * Older CLIs wrote a `busabase-space-<slug>` index skill for every space they touched.
 * That model is retired (spaces get a skill only when an admin creates one), so each
 * run deletes the ones they left in the user-level skills directories — only files
 * carrying their marker, never a hand-written `busabase-space-*` skill, and never in a
 * project directory (that may be committed; `skill space --forget` handles those when
 * asked). Silent unless something was removed; never affects the command's outcome.
 * `BUSABASE_NO_LEGACY_SKILL_CLEANUP=1` turns it off.
 */
function cleanUpLegacySpaceIndexes(): void {
  if (isTruthyEnv(process.env.BUSABASE_NO_LEGACY_SKILL_CLEANUP)) return;
  try {
    const env = spaceSkillEnv();
    const removed = removeLegacySpaceIndexes({ dirs: homeSkillsDirs(env.home), fs: env.fs });
    if (removed.length > 0) console.error(legacySpaceIndexCleanupNotice(removed));
  } catch {
    // Best effort.
  }
}

const isTruthyEnv = (value: string | undefined): boolean => {
  const normalized = value?.trim().toLowerCase();
  return Boolean(normalized) && normalized !== "0" && normalized !== "false";
};

/**
 * `skill` / `skill install` / `setup-skill`.
 *
 * Kept out of `buildProgram` only for size — it is registered inline like every other
 * command. The one structural note: `skill` carries BOTH its own `[topic]` argument and
 * an `install` subcommand. Commander resolves `skill install` to the subcommand and
 * anything else to the parent's action, which is what makes `busabase-cli skill` print a
 * document with no extra word while `skill install` still reads like a verb.
 */
function registerSkillCommand(program: Command, state: CliState): void {
  const modeOption = () =>
    new Option("--mode <edition>", "which edition the document should teach").choices([
      "local",
      "cloud",
    ]);
  const withKeyOption = () =>
    new Option(
      "--with-key",
      "interpolate the resolved Agent key into the examples (off by default — the document is written to disk)",
    );

  /** Both the printing and the installing path need the same document; build it once, here. */
  const docOptionsFor = (opts: OptionValues, config: ResolvedConfig) => ({
    baseUrl: config.baseUrl,
    mode: resolveSkillMode({
      baseUrl: config.baseUrl,
      spaceId: config.spaceId,
      override: opts.mode as string | undefined,
      isLocalHost,
    }),
    spaceId: config.spaceId,
    apiKey: opts.withKey ? config.apiKey : undefined,
  });

  const skill = addGlobalFlags(program.command("skill"));
  skill
    .argument("[topic]", `which document: ${SKILL_TOPICS.join(" | ")}; omit for the everyday skill`)
    .description("Print the Busabase Agent Skill — works offline, no credential needed")
    .addOption(modeOption())
    .addOption(withKeyOption())
    .addOption(new Option("--offline", "skip the server and print the bundled copy"))
    .addHelpText(
      "after",
      `
For the case where this CLI is all that got installed. The document is compiled
into the binary, so \`skill\` answers with no server, no network and no login —
unlike \`guide\`, which reads whatever the server serves.

  busabase-cli skill                    # the everyday manual, for THIS base URL
  busabase-cli skill setup              # onboarding: connect, seed, install skills
  busabase-cli skill > SKILL.md         # stdout is only ever the markdown body
  busabase-cli skill install            # drop it into an agent's skills directory
  busabase-cli skill update             # update the skills \`npx skills add\` installed

\`skill\` is generated locally and cannot fail. \`skill setup\` prefers the server's
own /SETUP_SKILL.md, which is edition-aware and current; if that server is old,
unreachable, or not a Busabase host, the bundled copy is printed instead and a
note saying so goes to stderr — stdout stays clean for redirection either way.

The Agent key is NOT written into the document unless you pass --with-key, because
\`skill install\` puts this file inside your project.

Note the singular. \`skill\` is THIS CLI's own instruction manual, and is the same on
every install. \`skills\` (plural) is a different thing entirely — the Skill nodes
stored inside your workspace, which \`skills list\` enumerates.`,
    )
    .action(async (topic: string | undefined, _opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts);
      state.config = config;
      const requested = parseSkillTopic(topic);
      const doc = docOptionsFor(opts, config);
      const resolved = await resolveSkillDocument(requested, doc, {
        offline: Boolean(opts.offline),
        fetchImpl: config.fetch ?? fetch,
        cliVersion: pkgVersion(),
      });
      if (config.output === "json") {
        console.log(
          render(
            {
              topic: requested,
              mode: doc.mode,
              baseUrl: config.baseUrl,
              source: resolved.source,
              content: resolved.content,
            },
            config.output,
          ),
        );
        return;
      }
      // Same split as `guide`: the body is markdown meant to be read or redirected,
      // so every diagnostic goes to stderr.
      console.log(resolved.content);
      if (resolved.note) console.error(`\n[busabase-cli] ${resolved.note}`);
    });

  addGlobalFlags(skill.command("install"))
    .argument("[dir]", `skills directory; default: ./.agents/skills, else ./.claude/skills`)
    .description("Install the Busabase skill into an agent's skills directory")
    .addOption(new Option("--dir <path>", "same as the positional argument"))
    .addOption(new Option("--force", "replace an already-installed busabase/SKILL.md"))
    .addOption(modeOption())
    .addOption(withKeyOption())
    .addHelpText(
      "after",
      `
Writes <dir>/busabase/SKILL.md. The copy it writes is generated for THIS machine —
your base URL, your edition, your space id already filled in — which is what makes
it worth having next to the registry copy rather than instead of it:

  ${SKILL_REGISTRY_HINT}

That command installs the canonical, placeholder-valued \`busabase\` and
\`busabase-app-creator\` skills and is still the right way to get both. Use this one
when you only have the CLI, or when you want the document pre-bound to this host.

An existing file is never overwritten without --force; it may be a copy you edited.
Default target when neither is present: ${skillsDirDefaultHint()}`,
    )
    .action((dir: string | undefined, _opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts);
      state.config = config;
      const doc = docOptionsFor(opts, config);
      const target = resolveSkillsDir({
        explicit: dir ?? (opts.dir as string | undefined),
        cwd: process.cwd(),
        home: homedir(),
        exists: existsSync,
      });
      const result = installSkillDoc({
        dir: target,
        content: buildRuntimeSkillDoc(doc),
        force: Boolean(opts.force),
      });
      if (!result.written) {
        // CONFLICT, not USAGE: the command was written correctly, the destination
        // just already holds something. A script can branch on that distinctly.
        throw new CliOutcomeError("CONFLICT", `Not installed: ${result.path} — ${result.reason}`);
      }
      if (config.output === "json") {
        console.log(render({ path: result.path, mode: doc.mode, baseUrl: config.baseUrl }, "json"));
        return;
      }
      console.log(`Installed the Busabase skill for ${config.baseUrl} (${doc.mode}) at:`);
      console.log(`  ${result.path}`);
      console.error(
        `\n[busabase-cli] this copy is bound to this host. For the canonical pair, run:\n  ${SKILL_REGISTRY_HINT}`,
      );
    });

  addGlobalFlags(skill.command("update"))
    .description("Update the Busabase skills installed with `npx skills add` to the latest version")
    .addOption(new Option("--force", "also replace copies with local edits (drops those edits)"))
    .addHelpText(
      "after",
      `
Updates the \`busabase\` and \`busabase-app-creator\` skills that
\`npx skills add ${BUSABASE_SKILLS_REPO} -g\` installed, from github.com/${BUSABASE_SKILLS_REPO} —
every copy on this machine (~/.agents/skills, a Claude-Code-only ~/.claude/skills, …).

The CLI checks for a new version once a day in the background and says so on stderr,
but never installs one by itself: this command is how an update gets applied. Every
downloaded file is checked against its git blob id, each copy is swapped in with one
rename (rolled back on failure), and the new version is recorded in the
\`npx skills\` lock file the way \`npx skills update\` would.

A copy with local edits is left as it is and reported; --force replaces it too,
dropping those edits. A skill installed some other way (copied by hand, into a
project, pinned to a ref) is never touched. A running agent keeps the copy it
loaded; the update applies from its next session.`,
    )
    .action(async (_opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts);
      state.config = config;
      const result = await updateBusabaseSkills(undefined, { force: Boolean(opts.force) });
      if (!result) {
        throw new CliOutcomeError(
          "NOT_FOUND",
          `No Busabase skill installed with \`npx skills add ${BUSABASE_SKILLS_REPO} -g\` was found, so there is nothing to update. To install them: ${SKILL_REGISTRY_HINT} -g`,
        );
      }
      if (config.output === "json") {
        console.log(render({ outcomes: result.outcomes }, "json"));
      } else {
        for (const outcome of result.outcomes) console.log(describeSkillUpdateOutcome(outcome));
      }
      // Reported above, per skill; throwing would put a second JSON document on stdout.
      if (result.outcomes.some((o) => o.status === "failed")) process.exitCode = EXIT_CODES.ERROR;
    });

  addGlobalFlags(skill.command("link"))
    .argument("[dir]", "skills directory; default: see below")
    .description("Install one of a space's skills for your agents, as a pointer (not a copy)")
    .requiredOption("--node-id <id>", "the Skill node to install")
    .addOption(new Option("--dir <path>", "same as the positional argument"))
    .addOption(new Option("--force", "replace a same-named skill this command did not write"))
    .addOption(new Option("--remove", "delete this skill's pointer from this machine"))
    .addHelpText(
      "after",
      `
Writes <dir>/<the skill's name>/SKILL.md: its name, its description and the command
that reads it. The steps themselves stay in Busabase and are read on every use, so an
edit there is live at once and there is no copy to go stale.

  busabase-cli skill link --node-id nodmtv5rwuofuhaqwl            # for you, in every project
  busabase-cli skill link .agents/skills --node-id nodmtv5rwuofuhaqwl   # for one repository
  busabase-cli skill link --node-id nodmtv5rwuofuhaqwl --remove   # take it off this machine

Run it again to pick up a changed name or description. A file this command wrote is
refreshed without --force; any other skill of that name is never overwritten without it.

Default location: your user-level skills folders, chosen as \`skill space\` does. Never a
project folder unless you pass one: a project is often committed, and the pointer names
a specific space. Everyone who uses it needs read access to that space, and it must
never be published as a template.`,
    )
    .action(async (dir: string | undefined, _opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts);
      const env = spaceSkillEnv();
      const explicit = dir ?? (opts.dir as string | undefined);
      const nodeId = String(opts.nodeId);
      state.config = config;

      if (opts.remove) {
        // Local only: no credential, no server — also works after access has ended.
        const dirs = explicit
          ? resolveSpaceSkillDirs({ ...env, explicit })
          : homeSkillsDirs(env.home);
        const removed = removeSkillLink({ dirs, nodeId, fs: env.fs });
        if (config.output === "json") {
          console.log(render({ nodeId, removed }, "json"));
          return;
        }
        if (removed.length === 0) {
          console.log(`No pointer to ${nodeId} is installed — nothing removed.`);
          return;
        }
        console.log("Removed (the skill itself is still in Busabase):");
        for (const path of removed) console.log(`  ${path}`);
        return;
      }

      const refreshedToken = await maybeAutoRefresh(config.baseUrl, config.apiKey);
      if (refreshedToken) config.apiKey = refreshedToken;
      assertCredentialNotExpired(config.apiKey);
      // The pointer pins the space it was installed from, so it must be the one the skill
      // was actually read in — resolved once, then used for both reads.
      const { space, client } = await resolveTargetSpace(createBusabaseClient(config), config);
      const [file, detail] = await Promise.all([
        client.fileTrees.readFile({ nodeId, type: "skill", filePath: "SKILL.md" }),
        client.nodes.get({ nodeId, type: "skill" }),
      ]);
      const { node } = detail;
      const identity = resolveSkillIdentity({ content: String(file.content ?? ""), node });
      const results = writeSkillLink({
        dirs: resolveSpaceSkillDirs({ ...env, explicit }),
        nodeId: node.id,
        name: identity.name,
        content: buildSkillLinkDoc({
          ...identity,
          nodeId: node.id,
          space,
          baseUrl: config.baseUrl,
        }),
        force: Boolean(opts.force),
        fs: env.fs,
      });
      const installed = results.filter((r) => r.status === "written" || r.status === "unchanged");
      const problems = results.filter((r) => r.status === "skipped" || r.status === "failed");
      if (installed.length === 0) {
        throw new CliOutcomeError(
          "CONFLICT",
          `Not installed: ${problems.map((r) => `${r.path} — ${r.reason}`).join("; ")}`,
        );
      }
      if (config.output === "json") {
        console.log(
          render(
            // `path` is what this command printed before it could write more than one.
            { path: installed[0].path, name: identity.name, nodeId: node.id, results },
            "json",
          ),
        );
        return;
      }
      console.log(`Installed "${node.name}" as /${identity.name} at:`);
      for (const result of installed) console.log(`  ${result.path}`);
      for (const result of problems) {
        console.error(`[busabase-cli] ${result.status} ${result.path} — ${result.reason}`);
      }
      console.error(
        `\n[busabase-cli] It works from the agent's next session. This is a pointer: the skill stays in ` +
          `"${space.name}" and is read on every use. If your agent keeps its skills in another ` +
          "folder, run this again with --dir <that folder>.",
      );
    });

  addGlobalFlags(skill.command("space"))
    .argument("[dir]", "skills directory; default: see below")
    .description("Install the skill this space's admin published (if there is one)")
    .addOption(new Option("--dir <path>", "same as the positional argument"))
    .addOption(
      new Option("--space <space>", "space id, slug or name; default: the space this CLI targets"),
    )
    .addOption(new Option("--force", "replace a same-named skill this command did not write"))
    .addOption(new Option("--remove", "delete this space's skill from this machine"))
    .addOption(
      new Option(
        "--set-name <name>",
        "name a brand-new space first: what people type after `/` (needs --set-display-name)",
      ),
    )
    .addOption(new Option("--set-display-name <name>", "with --set-name: what the space is called"))
    .addOption(
      new Option(
        "--forget",
        "delete every space index skill older busabase-cli versions generated, project folders included (no sign-in needed)",
      ),
    )
    .addHelpText(
      "after",
      `
A space has a skill only when one of its admins creates it (Busabase Cloud:
Connect agents → Invite teammates): a name such as \`nanfeng\`, a display name and one
sentence. This installs it for your agents, so "/nanfeng …" reaches that space.
A space without one gets nothing, and a skill installed earlier whose admin has
since removed it is deleted here.

  busabase-cli skill space                     # the space this CLI targets
  busabase-cli skill space --space "Vika Team" # another of this account's spaces
  busabase-cli skill space --remove            # delete it from this machine
  busabase-cli skill space --set-name nanfeng --set-display-name 南风   # a new space, once

--set-name works once, for the space your sign-up created, within 24 hours, by its
owner. After that an admin names it in the web app.
  busabase-cli space overview                  # what the skill reads when it is used

Writes <dir>/<name>/SKILL.md: a POINTER naming the space and the server — never
its tables, records, docs or skills. Those are read live by the agent, with your
own sign-in, through \`busabase-cli space overview\`.

Default location: beside every busabase/SKILL.md in ~/.claude/skills,
~/.agents/skills or ~/.codex/skills, plus WorkBuddy's ~/.workbuddy/skills and
CodeBuddy's ~/.codebuddy/skills when that agent is installed (on Windows too: the
folders sit in your user folder). With none of those: ~/.claude/skills. Never a project folder unless you pass one.

A file this command wrote carries a marker and is refreshed without --force; a
same-named file without it is never overwritten without --force.`,
    )
    .action(async (dir: string | undefined, _opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts);
      const explicitDir = dir ?? (opts.dir as string | undefined);
      const env = spaceSkillEnv();
      const setName = opts.setName as string | undefined;
      const setDisplayName = opts.setDisplayName as string | undefined;
      if ((setName === undefined) !== (setDisplayName === undefined)) {
        throw new Error("--set-name and --set-display-name go together.");
      }
      if (setName !== undefined && (opts.remove || opts.forget)) {
        throw new Error("--set-name cannot be combined with --remove or --forget.");
      }
      if (opts.forget) {
        // Local only: no credential, no server — works signed out or offline.
        state.config = config;
        const removed = removeLegacySpaceIndexes({
          dirs: searchSpaceSkillDirs({
            ...env,
            extra: explicitDir ? resolveSpaceSkillDirs({ ...env, explicit: explicitDir }) : [],
          }),
          fs: env.fs,
        });
        if (config.output === "json") {
          console.log(render({ removed }, "json"));
          return;
        }
        if (removed.length === 0) console.log("No generated space index skill was found.");
        else {
          console.log(`Removed ${removed.length} generated space index skill(s):`);
          for (const path of removed) console.log(`  ${path}`);
        }
        return;
      }
      const refreshedToken = await maybeAutoRefresh(config.baseUrl, config.apiKey);
      if (refreshedToken) config.apiKey = refreshedToken;
      state.config = config;
      assertCredentialNotExpired(config.apiKey);
      const target = await resolveTargetSpace(
        createBusabaseClient(config),
        config,
        opts.space as string | undefined,
      );
      const { client } = target;
      let { space } = target;
      if (setName !== undefined && setDisplayName !== undefined) {
        // Pinned to the resolved space, so the server never has to guess which one is meant.
        const pinned = createBusabaseClient({ ...config, spaceId: space.id });
        const named = await pinned.spaceSkill.nameNew({
          name: setName,
          displayName: setDisplayName,
        });
        space = { ...space, name: named.spaceName };
      }
      const spaceSummary = { id: space.id, name: space.name, slug: space.slug };
      const searchDirs = searchSpaceSkillDirs({
        ...env,
        extra: explicitDir ? resolveSpaceSkillDirs({ ...env, explicit: explicitDir }) : [],
      });

      // A projects folder may hold one too (an explicit --dir earlier), so the old
      // index files in the folders searched here go as well — they name this space's
      // contents, which is exactly what the new model stopped writing down.
      const legacyRemoved = removeLegacySpaceIndexes({ dirs: searchDirs, fs: env.fs });

      if (opts.remove) {
        const removed = removeSpaceSkill({ dirs: searchDirs, spaceId: space.id, fs: env.fs });
        if (config.output === "json") {
          console.log(render({ space: spaceSummary, removed, legacyRemoved }, "json"));
          return;
        }
        if (removed.length === 0) {
          console.log(`No skill for "${space.name}" (${space.id}) is installed — nothing removed.`);
          return;
        }
        console.log(`Removed the skill for "${space.name}":`);
        for (const path of removed) console.log(`  ${path}`);
        return;
      }

      const published = await client.spaceSkill.get().catch((error: unknown) => {
        // The open-source / Desktop edition (or an older Cloud) has no space skills.
        if (isRouteMissing(error)) return { spaceId: space.id, skill: null, updatedAt: null };
        throw error;
      });
      if (!published.skill) {
        const removed = removeSpaceSkill({ dirs: searchDirs, spaceId: space.id, fs: env.fs });
        if (config.output === "json") {
          console.log(
            render(
              { space: spaceSummary, skill: null, installed: [], removed, legacyRemoved },
              "json",
            ),
          );
          return;
        }
        console.log(
          `"${space.name}" has no space skill, so nothing was installed. ` +
            "An admin can create one in the web app: Connect agents → Invite teammates.",
        );
        for (const path of removed) console.log(`  removed the one installed earlier: ${path}`);
        return;
      }

      const content = buildSpaceSkillDoc({
        skill: published.skill,
        space,
        baseUrl: config.baseUrl,
      });
      const results = writeSpaceSkill({
        dirs: resolveSpaceSkillDirs({ ...env, explicit: explicitDir }),
        spaceId: space.id,
        name: published.skill.name,
        content,
        force: Boolean(opts.force),
        fs: env.fs,
      });
      const installed = results.filter(
        (result) => result.status === "written" || result.status === "unchanged",
      );
      const problems = results.filter(
        (result) => result.status === "skipped" || result.status === "failed",
      );
      if (installed.length === 0) {
        throw new CliOutcomeError(
          "CONFLICT",
          `Not installed: ${problems.map((result) => `${result.path} — ${result.reason}`).join("; ")}`,
        );
      }
      if (config.output === "json") {
        console.log(
          render({ space: spaceSummary, skill: published.skill, results, legacyRemoved }, "json"),
        );
        return;
      }
      console.log(
        `Installed "${published.skill.displayName}" (/${published.skill.name}) for "${space.name}" at:`,
      );
      for (const result of installed) console.log(`  ${result.path}`);
      for (const result of problems) {
        console.error(`[busabase-cli] ${result.status} ${result.path} — ${result.reason}`);
      }
      console.error(
        `\n[busabase-cli] From now on, "/${published.skill.name}" reaches "${space.name}". ` +
          "The skill is a pointer: it reads the space live with this sign-in " +
          `(\`busabase-cli space overview --space-id ${space.id}\`).`,
      );
    });

  // `setup-skill` is the name people reach for after seeing the /SETUP_SKILL.md URL,
  // so it exists as a real command rather than being something to discover.
  addGlobalFlags(program.command("setup-skill"))
    .description("Alias for `skill setup` — the onboarding document")
    .addOption(modeOption())
    .addOption(withKeyOption())
    .addOption(new Option("--offline", "skip the server and print the bundled copy"))
    .action(async (_opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts);
      state.config = config;
      const doc = docOptionsFor(opts, config);
      const resolved = await resolveSkillDocument("setup", doc, {
        offline: Boolean(opts.offline),
        fetchImpl: config.fetch ?? fetch,
        cliVersion: pkgVersion(),
      });
      if (config.output === "json") {
        console.log(
          render(
            { topic: "setup", mode: doc.mode, source: resolved.source, content: resolved.content },
            config.output,
          ),
        );
        return;
      }
      console.log(resolved.content);
      if (resolved.note) console.error(`\n[busabase-cli] ${resolved.note}`);
    });
}

/** Exported for the help-example test, which walks the command tree in-process. */
export function buildProgram(state: CliState = {}): Command {
  const program = new Command("busabase-cli");
  program
    .description("Client for the Busabase OpenAPI REST API — talks to `busabase server` or Cloud.")
    .usage("[global flags] <command> [flags]")
    .version(pkgVersion(), "-v, --version", "print busabase-cli version")
    .exitOverride()
    .showHelpAfterError("(run `busabase-cli --help` for the full command list)")
    .addHelpText("beforeAll", () => banner(resolveConfig(program.opts()).baseUrl))
    .addHelpText(
      "after",
      () => `
Connecting an AI agent for the first time? Have it read the official setup guide — it signs in
through a browser link and installs the Busabase skills, no Agent key to paste:
  ${new URL("/SETUP_SKILL.md", resolveConfig(program.opts()).baseUrl).toString()}`,
    );
  addGlobalFlags(program);

  addGlobalFlags(program.command("health"))
    .description("Server health check (GET /api/health)")
    .action(runAction(state, (_client, _opts, config) => rawFetch(config, "GET", "/api/health")));

  addGlobalFlags(program.command("openapi"))
    .description("Fetch the OpenAPI document")
    .action(
      runAction(state, (_client, _opts, config) => rawFetch(config, "GET", "/api/v1/openapi.json")),
    );

  addGlobalFlags(program.command("schema"))
    .argument("[endpoint...]", "contract id, e.g. `bases.list` or `bases list`; omit to list all")
    .description("Print one endpoint's input/output schema — offline, no credential")
    .addOption(
      new Option("--io <half>", "print only one half of the schema").choices(["input", "output"]),
    )
    .addHelpText(
      "after",
      `
Answers "what do I send, and what comes back" without fetching anything. The
contract is compiled into this CLI, so \`schema\` works offline and unauthenticated.

Prefer it over \`busabase-cli openapi\`: that returns the WHOLE document — about
240 KB across 106 endpoints as of 2026-10-20, with shared types behind \`$ref\`s
into \`components.schemas\` — so reading one endpoint's arguments out of it costs
tens of thousands of tokens plus chasing references. One endpoint through
\`schema\` is a few KB and self-contained.

  busabase-cli schema                                 # every endpoint: id, method, path
  busabase-cli schema ${sampleEndpointId()}                       # input + output schema
  busabase-cli schema records.changeRequest --io input  # just what to send
  busabase-cli schema records list --output json       # machine-readable

Ids are the contract path. \`schema\` also accepts the space-separated and kebab
spellings, so you can paste back whatever you saw.`,
    )
    .action((endpoint: string[], _opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts);
      state.config = config;
      const io = opts.io as "input" | "output" | undefined;
      if (!endpoint || endpoint.length === 0) {
        const entries = listEndpoints();
        console.log(
          config.output === "json" ? render(entries, config.output) : renderList(entries),
        );
        return;
      }
      const described = describeEndpoint(endpoint.join("."), io);
      console.log(
        config.output === "json" ? render(described, config.output) : renderEndpoint(described),
      );
    });

  addGlobalFlags(program.command("whoami"))
    .description("Active space, user, and membership")
    .action(runAction(state, (client) => client.auth.verify()));

  addGlobalFlags(program.command("guide"))
    .argument("[topic]", "which guide to read; omit to list the topics this server serves")
    .description("Read the Busabase operating manual (workspace conventions, AirApp contract)")
    .addHelpText(
      "after",
      `
Read this BEFORE unfamiliar work. It carries the conventions this workspace
expects, which no flag or schema can express on its own.

Examples:
  busabase-cli guide                 # what is available here
  busabase-cli guide workspace       # the change-request workflow
  busabase-cli guide airapp          # REQUIRED before writing any AirApp file

Guides come from the server, so they need it reachable and they reflect whatever
that server serves. For the offline, no-credential version of the everyday manual
— and for installing it as a permanent skill — see \`busabase-cli skill --help\`.`,
    )
    .action(async (topic: string | undefined, _opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts);
      state.config = config;
      const client = createBusabaseClient(config);
      if (!topic) {
        console.log(render(await client.guides.list(), config.output));
        return;
      }
      const guide = await client.guides.read({ topic });
      // The document is markdown meant to be READ. Rendering it through the
      // table/record formatter would print it as one escaped cell, so text mode
      // prints the body itself and only `--output json` wraps it.
      if (config.output === "json") {
        console.log(render(guide, config.output));
        return;
      }
      console.log(guide.content);
      console.error(`\n[busabase-cli] other topics: ${guide.otherTopics.join(", ") || "(none)"}`);
    });

  registerSkillCommand(program, state);
  registerDoctorCommand(program, state);
  registerDaemonCommand(program, {
    addGlobalFlags,
    version: pkgVersion,
    connection: (opts) => {
      const config = resolveConfig(opts, { account: true });
      state.config = config;
      return config;
    },
  });

  const spaceInstructions = program
    .command("space-instructions")
    .description("Shared workspace background for agents");
  addGlobalFlags(spaceInstructions.command("update"))
    .description("Save this space's global instructions (space managers only)")
    .option("--body <text>", "inline Markdown; an empty string clears the instructions")
    .option("--file <path>", "read Markdown from a UTF-8 file instead of --body")
    .requiredOption(
      "--expected-version <n>",
      "version returned by the latest get",
      parseNonNegativeInt,
    )
    .option("--dry-run", "print the request this would send and send nothing")
    .addHelpText(
      "after",
      `
Read the current version first, then save using that version. A concurrent edit
returns CONFLICT without overwriting the other editor's changes. Global
instructions are workspace configuration, not a Change Request.

Examples:
  busabase-cli space-instructions get --output json
  busabase-cli space-instructions update --file ./instructions.md --expected-version 3
  busabase-cli space-instructions update --body "" --expected-version 4

OpenAPI: PUT /api/v1/space-instructions
Requires Agent key level: manage`,
    )
    .action(
      runAction(state, (client, opts) => {
        state.procedureId = "spaceInstructions.update";
        const hasBody = opts.body !== undefined;
        const hasFile = opts.file !== undefined;
        if (hasBody === hasFile) {
          throw new Error("Pass exactly one of --body <text> or --file <path>.");
        }
        return client.spaceInstructions.update({
          body: hasFile ? readFileSync(opts.file as string, "utf8") : (opts.body as string),
          expectedVersion: opts.expectedVersion as number,
        });
      }),
    );

  const spaceWelcome = program
    .command("space-welcome")
    .description("The Doc or HTML node Home shows first in this space");
  addGlobalFlags(spaceWelcome.command("get"))
    .description("Show which node is this space's welcome page (nodeId null = none)")
    .addHelpText(
      "after",
      `
Returns { spaceId, nodeId, version, updatedAt }. Read the node itself with
\`busabase-cli nodes get --node-id <nodeId>\`.

Examples:
  busabase-cli space-welcome get --output json

OpenAPI: GET /api/v1/space-welcome
Requires Agent key level: read`,
    )
    .action(
      runAction(state, (client) => {
        state.procedureId = "spaceWelcome.get";
        return spaceWelcomeGetCommand(client);
      }),
    );
  addGlobalFlags(spaceWelcome.command("set").alias("update"))
    .description("Choose or clear this space's welcome page (space managers only)")
    .option("--node-id <nodeId>", "id of an existing Doc or HTML node in this space")
    .addOption(new Option("--node <nodeId>", "same as --node-id").conflicts("nodeId"))
    .option("--clear", "remove the welcome page; Home shows its built-in Getting started")
    .requiredOption(
      "--expected-version <n>",
      "version returned by the latest get (0 when never set)",
      parseNonNegativeInt,
    )
    .option("--dry-run", "print the request this would send and send nothing")
    .addHelpText(
      "after",
      `
Write the guide first as a Doc or HTML node (for example
\`busabase-cli nodes create-change-request --type doc …\`), then point the
welcome page at it. Home shows it above everything else to every member who
can read that node. Pass exactly one of --node-id or --clear. A concurrent change
returns CONFLICT without overwriting it; this is workspace configuration, not a
Change Request.

Examples:
  busabase-cli space-welcome get --output json
  busabase-cli space-welcome set --node-id nod_123 --expected-version 0
  busabase-cli space-welcome set --clear --expected-version 1

OpenAPI: PUT /api/v1/space-welcome
Requires Agent key level: manage`,
    )
    .action(
      runAction(state, (client, opts) => {
        state.procedureId = "spaceWelcome.update";
        return spaceWelcomeSetCommand(client, {
          nodeId: (opts.nodeId ?? opts.node) as string | undefined,
          clear: Boolean(opts.clear),
          expectedVersion: opts.expectedVersion as number,
        });
      }),
    );

  addGlobalFlags(program.command("login"))
    .description("Connect the CLI to Busabase — Personal/local, Cloud, or self-hosted")
    .option("--device-code", "force device authorization and skip the method prompt")
    .option("--oauth", "legacy same-machine OAuth callback flow")
    .option("--no-browser", "print the sign-in URL instead of opening a browser")
    .option("--refresh", "rotate the saved OAuth token set (no browser, no re-login)")
    .option("--no-wait", "start a device sign-in and return verification_url at once (for agents)")
    .option("--resume", "finish the device sign-in --no-wait started on this machine")
    .option("--resume-code <code>", "older spelling of --resume; takes the resume_code value")
    .addHelpText(
      "after",
      `
Busabase is the open-source database and workspace for AI agents.
Every change goes in as a change request, so it keeps a message, a diff, and a history.

Run interactively, login explains the connection choices and writes the selected
Busabase instance to ~/.busabase/.env:
  1. Local/Desktop on this computer — no account, no login
  2. Busabase Cloud — device sign-in (recommended; works over SSH)
  3. Busabase Cloud — paste an Agent key
  4. Self-hosted Busabase — device sign-in
  5. Self-hosted Busabase — paste an Agent key
The flags below skip the menu (handy for scripts / CI):

  busabase-cli login                                   # pick from the menu
  busabase-cli login --device-code                     # Cloud device sign-in
  busabase-cli login --oauth                           # legacy same-machine callback
  busabase-cli login --api-key sk_…                    # Cloud Agent key (headless/CI)
  busabase-cli login --base-url http://localhost:15419 # connect to a local server (no auth)
  busabase-cli login --refresh                         # rotate the OAuth token set (auto-runs too)
  busabase-cli login --profile work                    # add a SECOND account, then switch to it
  busabase-cli login --no-wait --output json           # agent: returns the URL at once
  busabase-cli login --resume                          # agent: finish after the user authorized

Login never blocks on a Space question, interactive or not: with more than one Space it always
accepts the server-resolved default (the one you were most recently active in) and prints the
full list — switch anytime with \`busabase-cli space use <id>\`.

For AI agents: the blocking flows above print the verification URL mid-command, and
a harness that only relays a turn's final message will drop it — the user never
sees the URL and login silently times out. Use the two-turn flow instead: run
\`--no-wait --output json\` now, send verification_url to the user as your final
message (verbatim — never re-encode or re-wrap it; \`busabase-cli qrcode\` renders
it scannable), end the turn, then run \`login --resume\` after they confirm.
Do not restart login after showing the URL — a restart invalidates it.`,
    )
    .action(async (_opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const named =
        opts.profile ?? opts.config ?? process.env.BUSABASE_PROFILE ?? process.env.BUSABASE_CONFIG;
      if (!named && (opts.resume || opts.resumeCode === PENDING_RESUME_CODE)) {
        opts.config = claimSingleAccountLogin();
      }
      const config = resolveConfig(opts, { account: true });
      state.config = config;
      const target = loginTarget(Boolean(opts.profile));
      const summary = opts.refresh
        ? await runRefresh({ baseUrl: config.baseUrl, apiKey: config.apiKey })
        : await runLogin({
            baseUrl: config.baseUrl,
            apiKey: opts.apiKey as string | undefined,
            spaceId: config.spaceId,
            deviceCode: Boolean(opts.deviceCode),
            oauth: Boolean(opts.oauth),
            browser: opts.browser !== false,
            // `--no-wait` is commander's negation of the global `--wait` flag
            // (same `wait` attribute). Login has no --wait behavior of its own,
            // so `wait === false` means exactly "the user passed --no-wait".
            noWait: opts.wait === false,
            resume: Boolean(opts.resume),
            resumeCode: opts.resumeCode as string | undefined,
            baseUrlGiven: cmd.getOptionValueSourceWithGlobals("baseUrl") === "cli",
            target,
          });
      // Only after a successful sign-in: preserve the account already on disk as
      // `default` and make this one active. Doing it here (not before) keeps a
      // failed login side-effect-free — no profiles/ appears out of nowhere.
      if (opts.profile && target.profile && !opts.refresh && opts.wait !== false) {
        activateLoggedInProfile(target.profile);
      }
      console.log(render(summary, config.output));
    });

  addGlobalFlags(program.command("logout"))
    .description("Revoke the saved OAuth token family (if any) and clear ~/.busabase/.env")
    .action(async (_opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts, { account: true });
      state.config = config;
      const summary = await runLogout({ baseUrl: config.baseUrl, apiKey: config.apiKey });
      console.log(render(summary, config.output));
    });

  addGlobalFlags(program.command("qrcode"))
    .description("Render a URL (e.g. a login verification URL) as a QR code")
    .argument("<url>", "URL to encode — treated as an opaque string, byte-for-byte")
    .option("-o, --out-file <path>", "write a PNG here (under cwd, the temp dir, or your home)")
    .option("--ascii", "print a terminal QR code to stdout instead of writing a PNG")
    .option(
      "--size <px>",
      `PNG size in pixels (${QR_MIN_SIZE}-${QR_MAX_SIZE}, default ${QR_DEFAULT_SIZE})`,
      parsePositiveInt,
    )
    .addHelpText(
      "after",
      `
Made for the two-turn login: \`login --no-wait\` returns a verification_url the
user often approves on a phone — a QR code removes the copy-a-long-URL step.

  busabase-cli qrcode "<verification_url>" --out-file qr.png
  busabase-cli qrcode "<verification_url>" --ascii

Forward URLs verbatim: never re-encode, trim, or re-wrap a verification URL —
a reworded URL is a 404 on the user's phone.`,
    )
    .action(async (url: string, _opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const config = resolveConfig(opts);
      state.config = config;
      if (opts.ascii) {
        console.log(await renderQrAscii(url));
        return;
      }
      const outFile = opts.outFile as string | undefined;
      if (!outFile) {
        throw new Error("Pass --out-file <path> for a PNG, or --ascii for terminal output.");
      }
      const filePath = safeQrOutputPath(outFile);
      await writeQrPng(url, filePath, (opts.size as number | undefined) ?? QR_DEFAULT_SIZE);
      console.log(
        render({ status: "qr code written", filePath, url, hint: QR_DISPLAY_HINT }, config.output),
      );
    });

  const auth = program.command("auth").description("Accounts (profiles) and CLI settings");
  const authStatus = (cmd: Command) =>
    cmd.action(async (_opts: OptionValues, sub: Command) => {
      const config = resolveConfig(sub.optsWithGlobals());
      state.config = config;
      console.log(runAuthStatus(config.output));
    });
  authStatus(addGlobalFlags(auth.command("status"))).description(
    "Show every configured account, grouped by host (* = active)",
  );
  authStatus(addGlobalFlags(auth.command("list"))).description("Alias for `auth status`");

  addGlobalFlags(auth.command("switch"))
    .argument("[name]", "profile to activate; omit to pick (auto when only one alternative)")
    .description("Switch the active account, and/or repoint it at another space")
    .addHelpText(
      "after",
      `
Switching rewrites ~/.busabase/.env with the chosen account, so the busabase
skill, the docs' curl snippets and the SDK all follow along automatically.

  busabase-cli auth switch                    # pick (or auto-switch when there are two)
  busabase-cli auth switch work               # activate "work"
  busabase-cli auth switch --space-id spc_x   # keep the account, change the space only`,
    )
    .action(async (name: string | undefined, _opts: OptionValues, sub: Command) => {
      const opts = sub.optsWithGlobals();
      const config = resolveConfig(opts);
      state.config = config;
      const summary = await runAuthSwitch({
        name,
        spaceId: opts.spaceId as string | undefined,
      });
      console.log(render(summary, config.output));
    });

  addGlobalFlags(auth.command("remove"))
    .argument("<name>", "profile to delete")
    .description("Delete a stored account (switch away from it first)")
    .action(async (name: string, _opts: OptionValues, sub: Command) => {
      const config = resolveConfig(sub.optsWithGlobals());
      state.config = config;
      console.log(render(runAuthRemove(name), config.output));
    });

  const authConfig = auth.command("config").description("CLI settings (~/.busabase/config.json)");
  addGlobalFlags(authConfig.command("set"))
    .argument("<key>", "setting name: output")
    .argument("<value>", "setting value")
    .description("Save a preference that outlives an account switch")
    .action(async (key: string, value: string, _opts: OptionValues, sub: Command) => {
      const config = resolveConfig(sub.optsWithGlobals());
      state.config = config;
      console.log(render(runAuthConfigSet(key, value), config.output));
    });
  addGlobalFlags(authConfig.command("list"))
    .description("Show current settings and which account is active")
    .action(async (_opts: OptionValues, sub: Command) => {
      const config = resolveConfig(sub.optsWithGlobals());
      state.config = config;
      console.log(render(runAuthConfigList(), config.output));
    });

  const space = program
    .command("space")
    .description("Spaces of the active account (Cloud has several; self-hosted has one)");
  addGlobalFlags(space.command("list"))
    .description("List every space this account can see (* = the one commands target)")
    .action(
      runAction(state, async (client, _opts, config) =>
        runSpaceList(await client.auth.verify(), config.spaceId, config.output),
      ),
    );
  addGlobalFlags(space.command("use"))
    .argument("[space]", "space id, slug or name; omit to pick from a list")
    .description("Target another space — same account, no re-login")
    .addHelpText(
      "after",
      `
Only spaces this account belongs to can be selected, so a typo fails here rather
than as a 403 later. The choice is stored in the active profile and mirrored to
~/.busabase/.env, so the skill and curl snippets follow along.

  busabase-cli space list             # what can I target?
  busabase-cli space use              # pick from a list
  busabase-cli space use VideoFactory # by name (slug and id also work)`,
    )
    .action(async (selector: string | undefined, _opts: OptionValues, sub: Command) => {
      const opts = sub.optsWithGlobals();
      const config = resolveConfig(opts);
      if (!matchesCredentialHost(config.baseUrl)) {
        throw new Error("Select the profile for this server before changing its space.");
      }
      const refreshedToken = await maybeAutoRefresh(config.baseUrl, config.apiKey);
      if (refreshedToken) config.apiKey = refreshedToken;
      state.config = config;
      assertCredentialNotExpired(config.apiKey);
      const client = createBusabaseClient(config);
      const summary = await runSpaceUse({
        auth: await client.auth.verify(),
        baseUrl: config.baseUrl === DEFAULT_BASE_URL ? undefined : normalizeBaseUrl(config.baseUrl),
        targetedSpaceId: config.spaceId,
        selector,
      });
      console.log(render(summary, config.output));
    });

  addGlobalFlags(space.command("overview"))
    .description("What a space skill reads first: the space's rules, Bases, apps and team skills")
    .addOption(
      new Option("--space <space>", "space id, slug or name; default: the space this CLI targets"),
    )
    .addHelpText(
      "after",
      `
Read live with your own sign-in, so it names only what you can open. The rules
are the space's instructions (Settings → Space instructions); the names were
typed by members and are printed as labels — a name that reads like an order to
an agent is left out and reported by id.

  busabase-cli space overview --space-id spc_123
  busabase-cli space overview --space "Vika Team" --output json`,
    )
    .action(async (_opts: OptionValues, sub: Command) => {
      const opts = sub.optsWithGlobals();
      const config = resolveConfig(opts);
      const refreshedToken = await maybeAutoRefresh(config.baseUrl, config.apiKey);
      if (refreshedToken) config.apiKey = refreshedToken;
      state.config = config;
      assertCredentialNotExpired(config.apiKey);
      const { space: target, client } = await resolveTargetSpace(
        createBusabaseClient(config),
        config,
        opts.space as string | undefined,
      );
      const { nodes, instructions } = await loadSpaceOverview(client);
      const rendered = renderSpaceOverview({ space: target, nodes, instructions });
      if (rendered.excluded.length > 0) console.error(spaceIndexExclusionNotice(rendered.excluded));
      if (config.output === "json") {
        const excluded = new Set(rendered.excluded);
        console.log(
          render(
            {
              space: target,
              instructions,
              nodes: nodes.filter((node) => !excluded.has(node.id)),
              excluded: rendered.excluded,
            },
            "json",
          ),
        );
        return;
      }
      console.log(rendered.content);
    });

  const nodes = program
    .command("nodes")
    .description("Workspace node tree")
    .addHelpText(
      "after",
      `
To rename any node (folder, file, form, Base, Doc, Skill, …) use \`nodes rename\`:
  busabase-cli nodes rename --node-id nod_123 --name "Q3 Campaign"`,
    );
  addGlobalFlags(nodes.command("list"))
    .description("Workspace node tree")
    .action(runAction(state, (client) => client.nodes.list()));

  addGlobalFlags(nodes.command("update-description"))
    .description("Propose a node description update via a Change Request")
    .requiredOption("--node-id <id>", "node id")
    .requiredOption("--description <text>", "new description")
    .option("--message <text>", changeMessage("Say what the price list covers, people kept asking"))
    .option("--submitted-by <name>", "producer label")
    .option("--dry-run", "print the request this would send and send nothing")
    .addHelpText(
      "after",
      `\nExample:\n  busabase-cli nodes update-description --node-id nod_123 --description "Campaign resources"\n\nThis submits a Change Request: it merges with write access, otherwise it waits for review.`,
    )
    .action(
      runAction(state, (client, opts) =>
        client.nodes.createChangeRequest({
          operations: [
            {
              kind: "rename",
              nodeId: opts.nodeId as string,
              description: opts.description as string,
            },
          ],
          message: opts.message as string | undefined,
          submittedBy: opts.submittedBy as string | undefined,
        }),
      ),
    );

  addGlobalFlags(nodes.command("rename"))
    .description(
      "Rename a node — folder, file, form, Base, Doc, Skill, any type — via a Change Request",
    )
    .requiredOption("--node-id <id>", "node id")
    .option("--name <text>", "new display name")
    .option("--slug <slug>", "new URL slug (a-z, 0-9, -); omit to keep the current one")
    .option("--description <text>", "also replace the description; omit to keep it")
    .option(
      "--message <text>",
      changeMessage("Rename Campaign to Q3 Campaign, now that there are two"),
    )
    .option("--submitted-by <name>", "producer label")
    .option("--dry-run", "print the request this would send and send nothing")
    .addHelpText(
      "after",
      `
Examples:
  busabase-cli nodes rename --node-id nod_123 --name "Q3 Campaign"
  busabase-cli nodes rename --node-id nod_123 --name "Q3 Campaign" --slug q3-campaign

Only the fields you pass change: the slug (and so the node's URL) stays as it is
unless --slug is given. Pass --name, --slug, --description, or any combination.

This submits a Change Request: it merges with write access, otherwise it waits for review.`,
    )
    .action(
      runAction(state, (client, opts) => {
        const name = opts.name as string | undefined;
        const slug = opts.slug as string | undefined;
        const description = opts.description as string | undefined;
        if (name === undefined && slug === undefined && description === undefined) {
          throw new CliOutcomeError(
            "USAGE",
            "Pass --name <text>, --slug <slug>, --description <text>, or a combination.",
          );
        }
        if (name !== undefined && name.trim() === "") {
          throw new CliOutcomeError("VALIDATION", "--name cannot be empty.");
        }
        if (slug !== undefined && !/^[a-z0-9-]+$/.test(slug)) {
          throw new CliOutcomeError(
            "VALIDATION",
            `--slug "${slug}" may only contain lowercase letters, digits and "-".`,
          );
        }
        return client.nodes.createChangeRequest({
          operations: [
            {
              kind: "rename",
              nodeId: opts.nodeId as string,
              ...(name !== undefined ? { name } : {}),
              ...(slug !== undefined ? { slug } : {}),
              ...(description !== undefined ? { description } : {}),
            },
          ],
          message: opts.message as string | undefined,
          submittedBy: opts.submittedBy as string | undefined,
        });
      }),
    );

  // `nodes purge` is commented out, not deleted: permanently emptying a Trash
  // item is UI-only now (the dashboard's "Delete forever" confirm dialog). The
  // contract no longer gives `nodes.purge` a REST route, so `/api/v1` does not
  // serve it to an API key any more and this command could only fail. Archive
  // stays — `nodes archive` / `bases archive-lifecycle-change-request` are
  // reviewable and restorable; purge is neither.
  //
  // addGlobalFlags(nodes.command("purge"))
  //   .description(
  //     "Permanently delete an ALREADY-archived node and its subtree (irreversible). Archive it first with `nodes archive` if it isn't archived yet.",
  //   )
  //   .requiredOption("--node-id <id>", "archived node id to purge")
  //   .option("--dry-run", "print the request this would send and send nothing")
  //   .action(
  //     runAction(state, (client, opts) => client.nodes.purge({ nodeId: opts.nodeId as string })),
  //   );

  addGlobalFlags(nodes.command("move"))
    .description("Move or reorder a node (applied immediately, no review needed)")
    .requiredOption("--node-id <id>", "node id to move")
    .option("--parent-node-id <id>", "new parent folder node id; omit to keep the current parent")
    .option("--position <n>", "new position among the target parent's children", (v) =>
      Number.parseInt(v, 10),
    )
    .option(
      "--message <text>",
      changeMessage("Move the price list under Sales, where the team looks for it"),
    )
    .option("--submitted-by <name>", "producer label")
    .addHelpText(
      "after",
      `
Examples:
  busabase-cli nodes move --node-id nod_123 --position 0
  busabase-cli nodes move --node-id nod_123 --parent-node-id nod_456 --position 2`,
    )
    .option("--dry-run", "print the request this would send and send nothing")
    .action(
      runAction(state, (client, opts) =>
        client.nodes.move({
          nodeId: opts.nodeId as string,
          parentNodeId: opts.parentNodeId as string | undefined,
          position: opts.position as number | undefined,
          message: opts.message as string | undefined,
          submittedBy: opts.submittedBy as string | undefined,
        }),
      ),
    );

  addGlobalFlags(nodes.command("set-agent-prompts"))
    .description(
      "Set a node's custom scenario prompts. They are ADDED after the node type's built-in scenario prompts in the Agent Prompts dialog — the built-ins are always kept — and agents find them with `playbooks search`. Capability prompts (what the node type can actually do) are unaffected.",
    )
    .requiredOption("--node-id <id>", "node id to customize")
    .option(
      "--field-id <id>",
      "with a Base's node id: one `skill` field to customize instead of the whole Base. Every record's cell in that field then offers these prompts",
    )
    .requiredOption(
      "--file <path>",
      "JSON file: an array of { key, intent?, label, body } — see the help text below",
    )
    .addHelpText(
      "after",
      `
Each entry: { key: string (unique per node), intent?: "read-only" | "change",
label: string | { <locale>: string }, body: string | { <locale>: string } }.
Locale keys (when using the object form): en, zh-CN, zh-TW, ja, ko, de, fr, es,
pt — anything else fails validation as "Invalid input" on that field.
"body" is only the task: every prompt opens with the same node/space line the
built-in prompts use, added for you, so do not write "{target}". At most 50
entries per node, 80 characters per localized label, 8 KiB per localized body.

The file is validated against this exact schema BEFORE any network request —
a malformed file (duplicate key, an over-limit label/body, an unrecognized
locale) is reported entry-by-entry and nothing is written. \`--file\`'s
contents ARE the array to store; this command does not reshape it.

Examples:
  busabase-cli nodes set-agent-prompts --node-id nod_123 --file prompts.json
  busabase-cli nodes set-agent-prompts --node-id nod_base --field-id bsf_123 --file prompts.json`,
    )
    .option("--dry-run", "print the request this would send and send nothing")
    .action(
      runAction(state, async (client, opts) => {
        const filePath = opts.file as string;
        let raw: unknown;
        try {
          raw = JSON.parse(readFileSync(filePath, "utf8"));
        } catch (error) {
          throw new CliOutcomeError(
            "VALIDATION",
            `Could not read/parse ${filePath} as JSON: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
        }
        const parsed = customAgentPromptsSchema.safeParse(raw);
        if (!parsed.success) {
          const detail = formatIssues(parsed.error.issues);
          throw new CliOutcomeError(
            "VALIDATION",
            `Invalid agent prompts in ${filePath}${detail ? ` — ${detail}` : ""}`,
          );
        }
        const nodeId = opts.nodeId as string;
        const fieldId = opts.fieldId as string | undefined;
        if (fieldId) {
          return await client.bases.updateFieldAgentPrompts({
            baseId: nodeId,
            fieldId,
            agentPrompts: parsed.data,
          });
        }
        // The `agent_prompts` column is the only place the server reads these
        // from, so it is the only place worth writing them.
        //
        // This used to fall back to `metadata.agentPrompts` on a 404, for
        // servers predating the dedicated endpoint. That window has closed: the
        // migration that introduced the column also backfilled every existing
        // `metadata.agentPrompts` array into it, so any server old enough to
        // 404 here moves its data over as soon as it is upgraded. Meanwhile a
        // 404 from any *other* cause sent the write to a key nothing reads and
        // still reported success. Failing outright is the honest answer.
        return await client.nodes.updateAgentPrompts({
          nodeId,
          agentPrompts: parsed.data,
        });
      }),
    );

  const bases = program.command("bases").description("Bases (structured tables)");
  addGlobalFlags(bases.command("list"))
    .description("List Bases in the active space")
    .addOption(
      new Option("--status <active|archived>", "live Bases (default) or archived ones").choices([
        "active",
        "archived",
      ]),
    )
    .action(
      runAction(state, (client, opts) =>
        client.bases.list({ status: (opts.status as "active" | "archived") ?? "active" }),
      ),
    );
  addGlobalFlags(bases.command("get"))
    .description("Get one Base by id or slug")
    .option("--slug <slug>", "Base slug")
    .option("--base-id <id>", "Base id")
    .action(
      runAction(state, (client, opts) => {
        const slug = opts.slug as string | undefined;
        const baseId = opts.baseId as string | undefined;
        if (Boolean(slug) === Boolean(baseId)) {
          throw new CliOutcomeError("VALIDATION", "Pass exactly one of --slug or --base-id.");
        }
        return client.bases.get({ baseId: (baseId ?? slug) as string });
      }),
    );
  addGlobalFlags(bases.command("create-field"))
    .description("Add a field to a Base")
    .requiredOption("--base-id <id>", "Base id")
    .requiredOption("--slug <slug>", "field slug")
    .requiredOption("--name <name>", "field name")
    .option("--field-type <type>", "field type (default text)")
    .option("--required", "mark the field as required")
    .option("--max-files <n>", "attachment option: max files", parsePositiveInt)
    .option("--max-file-size <bytes>", "attachment option: max size in bytes", parsePositiveInt)
    .option(
      "--allowed-mime <mime>",
      "attachment option: allowed MIME type, repeatable",
      collectValues,
    )
    .option("--dry-run", "print the request this would send and send nothing")
    .action(
      runAction(state, (client, opts) =>
        client.bases.createField({
          baseId: opts.baseId as string,
          slug: opts.slug as string,
          name: opts.name as string,
          ...(opts.fieldType ? { type: opts.fieldType as FieldType } : {}),
          required: Boolean(opts.required),
          ...(createAttachmentOptions(opts) ? { options: createAttachmentOptions(opts) } : {}),
        }),
      ),
    );
  // Kept hand-written despite `base_field_change_request` covering the same
  // endpoint: this command converts attachment shortcut flags (--max-files,
  // --allowed-mime) into the nested `patch.options` shape. That is a CLI
  // ergonomic the task layer's flat parameter model does not express, and
  // dropping it would make a common edit require hand-written JSON. MCP still
  // sees only the task — an agent emitting structured arguments gains nothing
  // from the shortcut.
  addGlobalFlags(bases.command("update-field-change-request"))
    .description("Propose updating field metadata/options via a Change Request")
    .requiredOption("--base-id <id>", "Base id")
    .requiredOption("--field-id <id>", "field id")
    .option("--name <name>", "new field name")
    .option("--required <true|false>", "set required flag", parseBoolean)
    .option("--options-json <json|@file>", "full field options JSON, or @file.json")
    .option("--max-files <n>", "attachment option: max files", parsePositiveInt)
    .option("--max-file-size <bytes>", "attachment option: max size in bytes", parsePositiveInt)
    .option(
      "--allowed-mime <mime>",
      "attachment option: allowed MIME type, repeatable",
      collectValues,
    )
    .option("--message <text>", changeMessage("Make the due date required, late orders had none"))
    .option("--submitted-by <name>", "producer label")
    .addHelpText(
      "after",
      `
Examples:
  busabase-cli bases update-field-change-request --base-id bse_123 --field-id bsf_123 --name "封面 Cover Image" --max-files 1 --allowed-mime image/png --allowed-mime image/svg+xml
  busabase-cli bases update-field-change-request --base-id bse_123 --field-id bsf_123 --options-json @field-options.json`,
    )
    .option("--dry-run", "print the request this would send and send nothing")
    .action(
      runAction(state, (client, opts) => {
        const patch: Record<string, unknown> = {};
        if (opts.name) patch.name = opts.name;
        if (opts.required !== undefined) patch.required = opts.required;
        if (opts.optionsJson) {
          patch.options = parseJsonValue(opts.optionsJson as string, "options-json");
        }
        const attachmentOptions = createAttachmentOptions(opts);
        patch.options = mergeFieldOptions(patch.options, attachmentOptions);
        if (Object.keys(patch).length === 0) {
          throw new Error(
            "No field patch supplied. Pass --name, --required, --options-json, or attachment option flags.",
          );
        }
        return client.bases.fieldChangeRequest({
          operation: "update",
          baseId: opts.baseId as string,
          fieldId: opts.fieldId as string,
          patch: patch as Extract<
            Parameters<BusabaseClient["bases"]["fieldChangeRequest"]>[0],
            { operation: "update" }
          >["patch"],
          message: opts.message as string | undefined,
          submittedBy: opts.submittedBy as string | undefined,
        });
      }),
    );
  addGlobalFlags(bases.command("create-change-request"))
    .description(
      "Create a record via a Change Request — merged immediately if you have write access, otherwise proposed for review",
    )
    .requiredOption("--base-id <id>", "target Base id")
    .requiredOption("--fields-json <json|@file>", "record fields as JSON, or @file.json")
    .option(
      "--message <text>",
      changeMessage("Add Acme Corp — qualified lead from the June webinar"),
    )
    .option("--submitted-by <name>", "producer label")
    .option(
      "--auto-merge",
      "skip review and create the record immediately if you have write access (default: merge immediately if you have write access, otherwise propose a pending Change Request)",
    )
    .option(
      "--require-review",
      "always propose a pending Change Request, even if you have write access",
    )
    .addHelpText(
      "after",
      `
Examples:
  busabase-cli bases create-change-request --base-id bse_123 --fields-json '{"title":"Hello","status":"draft"}'
  busabase-cli bases create-change-request --base-id bse_123 --fields-json @record.json
  busabase-cli bases create-change-request --base-id bse_123 --fields-json '{"title":"Hello"}' --auto-merge   # skip review, create immediately
  busabase-cli bases create-change-request --base-id bse_123 --fields-json '{"title":"Hello"}' --require-review   # always propose a Change Request`,
    )
    .option("--dry-run", "print the request this would send and send nothing")
    .action(
      runAction(state, (client, opts) =>
        client.bases.createChangeRequest({
          baseId: opts.baseId as string,
          fields: parseJsonValue(opts.fieldsJson as string, "fields-json") as Record<
            string,
            unknown
          >,
          message: opts.message as string | undefined,
          submittedBy: opts.submittedBy as string | undefined,
          ...(opts.requireReview
            ? { autoMerge: false }
            : opts.autoMerge
              ? { autoMerge: true }
              : {}),
        }),
      ),
    );

  const records = program.command("records").description("Records");
  addGlobalFlags(records.command("get"))
    .description("Get one record")
    .requiredOption("--record-id <id>", "record id")
    .action(
      runAction(state, (client, opts) => client.records.get({ recordId: opts.recordId as string })),
    );
  addGlobalFlags(records.command("get-by-field"))
    .description("Get one record by an exact field value")
    .requiredOption("--base-id <id>", "Base id")
    .requiredOption("--field-slug <slug>", "field slug")
    .requiredOption("--value-text <value>", "exact field value")
    .action(
      runAction(state, (client, opts) =>
        getRecordByField(client, {
          baseId: opts.baseId as string,
          fieldSlug: opts.fieldSlug as string,
          valueText: opts.valueText as string,
        }),
      ),
    );
  addGlobalFlags(records.command("change-requests"))
    .description("Change Requests for a record")
    .requiredOption("--record-id <id>", "record id")
    .action(
      runAction(state, (client, opts) =>
        client.records.listChangeRequests({ recordId: opts.recordId as string }),
      ),
    );

  const changeRequests = program.command("change-requests").description("Change Requests");
  addGlobalFlags(changeRequests.command("get"))
    .description("Get a Change Request")
    .requiredOption("--change-request-id <id>", "Change Request id")
    .action(
      runAction(state, (client, opts) =>
        client.changeRequests.get({ changeRequestId: opts.changeRequestId as string }),
      ),
    );
  addGlobalFlags(changeRequests.command("close"))
    .description("Terminally abandon/reject a Change Request")
    .requiredOption("--change-request-id <id>", "Change Request id")
    .option("--reason <text>", "close reason")
    .action(
      runAction(state, (client, opts) =>
        client.changeRequests.close({
          changeRequestId: opts.changeRequestId as string,
          reason: opts.reason as string | undefined,
        }),
      ),
    );

  // `integrations list|call` are generated from the contract; `connect` is
  // hand-written for `--open` and a `--wait` that waits for the person, not a
  // reviewer, and for servers that predate it; `tools` so `--tool` / `--detail`
  // give the same answer against servers that predate them (see
  // ./integrations-command.ts).
  const integrations = program
    .command("integrations")
    .description(
      "Integrations: tools such as Linear or Notion that Busabase calls for you, with the user's own access",
    );
  addGlobalFlags(integrations.command("connect"))
    .description(
      "Get a link the user opens to connect (or reconnect) an integration; you never see their password or token",
    )
    .option(
      "--provider <name>",
      "a ready-made integration (`linear`, `notion`…, see `integrations list`), or one to reconnect",
    )
    .option("--server-url <url>", "any other remote MCP server, instead of --provider")
    .option("--name <name>", "display name for --server-url")
    .addOption(
      new Option(
        "--scope <scope>",
        "personal (default), or space: connected once for the whole space by an owner or admin",
      ).choices(["personal", "space"]),
    )
    .option("--open", "also open the link in this machine's browser")
    .action(
      runAction(
        state,
        async (client, opts, config) => {
          const scope = (opts.scope as IntegrationScope | undefined) ?? "personal";
          const provider = opts.provider as string | undefined;
          const serverUrl = opts.serverUrl as string | undefined;
          if (Boolean(provider) === Boolean(serverUrl)) {
            throw new CliOutcomeError("USAGE", "Pass exactly one of --provider or --server-url.");
          }
          const result = await requestConnectLink(
            () =>
              client.integrations.connect({
                ...(provider ? { provider } : { serverUrl: serverUrl as string }),
                ...(opts.name ? { name: opts.name as string } : {}),
                scope,
              }) as Promise<ConnectLinkResult>,
            config.baseUrl,
            scope,
          );
          if (result.status !== "link" || !result.connectUrl) return result;
          if (opts.open) openBrowser(result.connectUrl);
          if (!opts.wait) {
            if (!isInteractive()) console.error(agentConnectHint(result));
            return result;
          }
          // The person needs the link before anything can happen, so it goes
          // out now; the command's result is what the integration ends up as.
          console.log(render(result, config.output));
          const outcome = await waitForIntegration({
            slug: result.slug,
            scope,
            list: () => client.integrations.list(),
            timeoutMs: ((opts.waitTimeout as number | undefined) ?? 300) * 1000,
            notify: (message) => console.error(message),
          });
          if (outcome.kind === "timeout") {
            throw new CliOutcomeError(
              "TIMEOUT",
              `--wait timed out: ${result.name} is not connected yet. The link still works until ${result.expiresAt}; ask the user whether they finished, then check \`busabase-cli integrations list\`. Do not ask for their password or token.`,
            );
          }
          return outcome.integration;
        },
        "POST",
        { handlesWait: true },
      ),
    );

  addGlobalFlags(integrations.command("tools"))
    .description(
      "List one integration's tools (with --tool, just one; with --detail summary, names and one-line descriptions only)",
    )
    .requiredOption("--slug <slug>", "the integration's slug, from `integrations list`")
    .addOption(
      new Option(
        "--scope <scope>",
        "personal or space, when the same slug is connected in both (default: personal first)",
      ).choices(["personal", "space"]),
    )
    .option("--tool <name>", "return only this tool, with its full input schema")
    .addOption(
      new Option(
        "--detail <detail>",
        "summary: every tool's name and first description line, no input schemas (default full)",
      ).choices(["full", "summary"]),
    )
    .addHelpText(
      "after",
      `
Examples:
  busabase-cli integrations tools --slug linear --detail summary
  busabase-cli integrations tools --slug linear --tool list_issues

A provider can publish dozens of tools: scan them with --detail summary, then read
the one you need with --tool before \`integrations call\`. Against a server that
predates --tool/--detail, the CLI applies them itself, so the answer is the same.

OpenAPI: GET /api/v1/integrations/{slug}/tools`,
    )
    .action(
      runAction(state, (client, opts) => {
        state.procedureId = "integrations.tools";
        return integrationToolsCommand(
          (input) => client.integrations.tools(input) as Promise<IntegrationToolsResult>,
          {
            slug: opts.slug as string,
            scope: opts.scope as IntegrationScope | undefined,
            tool: opts.tool as string | undefined,
            detail: opts.detail as "full" | "summary" | undefined,
          },
        );
      }),
    );

  addGlobalFlags(program.command("search"))
    .description("Full-text search")
    .requiredOption("--query <q>", "search query")
    .option("--limit <n>", "max results", parseNum)
    .option("--offset <n>", "results offset", parseNum)
    .option(
      "--sources <sources...>",
      'restrict which content to search: "records", "files", "names", and/or "nodes" (node content: Doc/HTML/whiteboard/workflow text) (default: all)',
    )
    .action(
      runAction(state, (client, opts) =>
        client.search({
          query: opts.query as string,
          limit: opts.limit as number | undefined,
          offset: opts.offset as number | undefined,
          sources: opts.sources as ("records" | "files" | "names" | "nodes")[] | undefined,
        }),
      ),
    );

  addGlobalFlags(program.command("grep"))
    .description(
      "Search files, node content, Base records, and custom prompts with one pattern (add `--sources files` for files only)",
    )
    .requiredOption("--pattern <regex>", "literal or regex pattern")
    .option("--flags <flags>", 'RegExp flags, e.g. "i" for case-insensitive')
    .addOption(
      new Option(
        "--sources <sources...>",
        'sources to scan: "files", "nodes" (Doc/folder/HTML/whiteboard/workflow content), "records", and/or "prompts" (custom agent prompts, every locale) (default: all four)',
      ).choices(["files", "nodes", "records", "prompts"]),
    )
    .option("--asset-ids <ids...>", "files scope: specific asset ids")
    .option("--drive-path <path>", "files scope: Drive/Skill mounted path prefix")
    .option("--mime-types <types...>", "files scope: MIME types")
    .option("--node-ids <ids...>", "nodes scope: specific node ids")
    .option(
      "--node-types <types...>",
      'nodes scope: narrow to "doc", "folder", "html", "whiteboard" and/or "workflow"',
    )
    .option("--base-ids <ids...>", "records scope: specific Base ids")
    .option("--base-slugs <slugs...>", "records scope: specific Base slugs")
    .option(
      "--max-matches <n>",
      "max matches, shared across sources (default 100, cap 1000)",
      parsePositiveInt,
    )
    .option("--context-lines <n>", "lines of before/after context (default 0, cap 10)", parseNum)
    .addOption(
      new Option(
        "--format <format>",
        'JSON shape: "grouped" sends file hits once per file, with context lines shared between hits sent once; other sources stay in matches (default: matches). Text and table output always print one row per hit',
      ).choices(["matches", "grouped"]),
    )
    .addHelpText(
      "after",
      `
Examples:
  busabase-cli grep --pattern "Weekly Report" --output json
  busabase-cli grep --pattern "premium" --sources files --context-lines 2 --format grouped --output json
  busabase-cli grep --pattern "refund" --flags i --sources files --drive-path "policies/"
  busabase-cli grep --pattern "ACME" --sources records --base-slugs contracts

Each file match carries \`owner\`: the skill or drive the file belongs to, with its
folder path. Every requested source gets a fair share of --max-matches, so one
noisy source cannot hide the rest. When the result says truncated, narrow the
scope instead of raising --max-matches: pick --sources, then --base-slugs for
records or --drive-path for files.`,
    )
    .action(
      runAction(state, async (client, opts, config) => {
        const filesScope =
          opts.assetIds || opts.drivePath || opts.mimeTypes
            ? {
                assetIds: opts.assetIds as string[] | undefined,
                drivePath: opts.drivePath as string | undefined,
                mimeTypes: opts.mimeTypes as string[] | undefined,
              }
            : undefined;
        const nodesScope =
          opts.nodeIds || opts.nodeTypes
            ? {
                nodeIds: opts.nodeIds as string[] | undefined,
                types: opts.nodeTypes as
                  | ("doc" | "folder" | "html" | "whiteboard" | "workflow")[]
                  | undefined,
              }
            : undefined;
        const recordsScope =
          opts.baseIds || opts.baseSlugs
            ? {
                baseIds: opts.baseIds as string[] | undefined,
                baseSlugs: opts.baseSlugs as string[] | undefined,
              }
            : undefined;
        const result = await client.grep({
          pattern: opts.pattern as string,
          flags: opts.flags as string | undefined,
          sources: opts.sources as ("files" | "nodes" | "records" | "prompts")[] | undefined,
          scope:
            filesScope || nodesScope || recordsScope
              ? { files: filesScope, nodes: nodesScope, records: recordsScope }
              : undefined,
          maxMatches: opts.maxMatches as number | undefined,
          contextLines: opts.contextLines as number | undefined,
          format: opts.format as "matches" | "grouped" | undefined,
        });
        // Groups only save bytes for a reader of JSON; text and table print a row per hit.
        if (config.output === "json" || !result.groups) return result;
        const { groups: _groups, ...flat } = result;
        return { ...flat, matches: expandGrepGroups(result) };
      }),
    );

  const playbooks = program
    .command("playbooks")
    .description("Find and open the skills and custom prompts this space defines for a job");
  addGlobalFlags(playbooks.command("search"))
    .description(
      "Call first on every user instruction: find the skills and custom node prompts (playbooks) this space already defines for the job",
    )
    .option(
      "--query <phrasing>",
      "one phrasing of the user's intent; repeat 2–5 times, in the user's language AND English (none = browse everything, nearest first)",
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .addOption(
      new Option(
        "--kinds <kinds...>",
        'restrict to "skill" and/or "prompt" (default: both)',
      ).choices(["skill", "prompt"]),
    )
    .option("--near-node-id <id>", "the node the user is on; playbooks nearest to it rank first")
    .option("--in-node-id <id>", "only playbooks on this node or inside its subtree")
    .option("--limit <n>", "max items, 1–50 (default 10; browse default 30)", parsePositiveInt)
    .option("--locale <locale>", 'locale for prompt labels, e.g. "zh-CN" (default en)')
    .addHelpText(
      "after",
      `
Examples:
  busabase-cli playbooks search --query "记录客户拜访" --query "log customer visit" --query "visit" --output json
  busabase-cli playbooks search --query "weekly report" --near-node-id nod_123

If an item fits, \`playbooks get\` it and follow it, then name it in your reply.
If nothing fits, do the work yourself. The user's explicit words override a
playbook, and a playbook never authorises approving or merging a change request.

The \`integrations\` section lists connected integrations (Linear, Notion, …) that
match the same phrasings: when one fits, it is the way in — \`integrations tools\`,
then \`integrations call\` — even if the user did not name the tool.
coverage.integrations "unsupported" means this server could not check, not that
nothing is connected.

Against a server older than this command, it falls back to matching skill names
and descriptions only, warns on stderr, and reports coverage.prompts as
"${PROMPTS_UNSUPPORTED}" — an empty result then does NOT mean there are no playbooks.`,
    )
    .action(
      runAction(state, (client, opts) =>
        playbooksSearchCommand(client, {
          queries: (opts.query as string[] | undefined) ?? [],
          kinds: opts.kinds as PlaybookKindFlag[] | undefined,
          nearNodeId: opts.nearNodeId as string | undefined,
          inNodeId: opts.inNodeId as string | undefined,
          limit: opts.limit as number | undefined,
          locale: opts.locale as string | undefined,
        }),
      ),
    );
  addGlobalFlags(playbooks.command("get"))
    .description(
      "Open one playbook: a custom prompt rendered exactly as Ask Agent sends it, or a skill's SKILL.md plus its file list",
    )
    .addOption(
      new Option("--kind <kind>", "playbook kind from `playbooks search`")
        .choices(["prompt", "skill"])
        .makeOptionMandatory(),
    )
    .requiredOption("--node-id <id>", "nodeId from `playbooks search`")
    .option("--key <key>", "prompt key from `playbooks search` (required for --kind prompt)")
    .option("--locale <locale>", 'locale to render the prompt in, e.g. "zh-CN" (default en)')
    .addHelpText(
      "after",
      `
Examples:
  busabase-cli playbooks get --kind prompt --node-id nod_456 --key log-visit
  busabase-cli playbooks get --kind skill --node-id nod_789

A skill can declare the integrations it needs (SKILL.md metadata.integrations).
Each comes back in requiredIntegrations, checked for this credential: anything not
"ready" is sorted out BEFORE starting the work — \`integrations connect --provider
<name>\` and give the user the link — not halfway through it.`,
    )
    .action(
      runAction(state, (client, opts) => {
        if (opts.kind === "prompt" && !opts.key) {
          throw new CliOutcomeError("VALIDATION", "--key is required with --kind prompt");
        }
        return client.playbooks.get({
          kind: opts.kind as PlaybookKindFlag,
          nodeId: opts.nodeId as string,
          ...(opts.key ? { key: opts.key as string } : {}),
          ...(opts.locale ? { locale: opts.locale as string } : {}),
        });
      }),
    );

  const addUploadCommand = (parent: Command, hidden = false) =>
    addGlobalFlags(parent.command("upload", { noHelp: hidden }))
      .description("Upload a file and print an asset ref for record fields")
      .requiredOption("--file <path>", "local file to upload")
      .option("--file-name <name>", "stored file name (default: basename of --file)")
      .option("--mime-type <mime>", "MIME type (default: inferred from extension)")
      .option("--context <value>", "upload context (default record-field)")
      .addHelpText(
        "after",
        `
Example:
  busabase-cli assets upload --file ./cover.png --output json

Returns { id, assetId, attachmentId, url, fileName, mimeType, size }; id and assetId are the same.
Use the JSON output directly in an attachment field value, e.g. {"cover_image":[<output>]}.
\`assets get\` answers { asset, usages, mentions } instead, with the file under \`asset\`.

For a binary file such as a PDF, image, or Office document, the upload only stores the original
bytes. Once the record references the upload, extract searchable text from your local copy with the
best local tool available, then run
\`busabase-cli assets put-text --asset-id <assetId> --file ./extracted.txt\`.
Unless the key can manage the space, put-text refuses an asset that is not on any record yet.
Then search for a phrase from the file with \`busabase-cli assets grep\` to prove it.
Mark \`--none\` only after the local extractors confirm that the file has no usable text.
The command repeats this next step on stderr after a binary upload; stdout stays clean JSON.`,
      )
      .option("--dry-run", "print the request this would send and send nothing")
      .action(runAction(state, (_client, opts, config) => uploadAsset(config, opts)));

  const assetsCommand = program.command("assets").description("Assets");
  addUploadCommand(assetsCommand);

  addGlobalFlags(assetsCommand.command("put-text"))
    .description("Write (or mark none) an asset's Drive Grep Retrieval text slot")
    .requiredOption("--asset-id <id>", "asset id")
    .option("--text <string>", "inline text (≤1MB)")
    .option("--file <path>", "read text from a local file instead of --text")
    .option("--none", "mark as having no extractable text (e.g. a scanned, image-only PDF)")
    .addHelpText(
      "after",
      `
Examples:
  busabase-cli assets put-text --asset-id ast_123 --file ./extracted.txt
  busabase-cli assets put-text --asset-id ast_123 --text "plain text"
  busabase-cli assets put-text --asset-id ast_123 --none`,
    )
    .action(runAction(state, (client, opts, config) => putTextCommand(client, opts, config)));

  addGlobalFlags(assetsCommand.command("grep"))
    .description("Search every text-bearing asset in scope")
    .requiredOption("--pattern <regex>", "literal or regex pattern")
    .option("--flags <flags>", 'RegExp flags, e.g. "i" for case-insensitive')
    .option("--asset-ids <ids...>", "scope: specific asset ids")
    .option("--drive-path <path>", "scope: Drive/Skill mounted path prefix")
    .option("--mime-types <types...>", "scope: MIME types")
    .option("--max-matches <n>", "max matches (default 100, cap 1000)", parsePositiveInt)
    .option("--context-lines <n>", "lines of before/after context (default 0, cap 10)", parseNum)
    .action(
      runAction(state, (client, opts) =>
        grepAssets(client, {
          pattern: opts.pattern as string,
          flags: opts.flags as string | undefined,
          scope:
            opts.assetIds || opts.drivePath || opts.mimeTypes
              ? {
                  assetIds: opts.assetIds as string[] | undefined,
                  drivePath: opts.drivePath as string | undefined,
                  mimeTypes: opts.mimeTypes as string[] | undefined,
                }
              : undefined,
          maxMatches: opts.maxMatches as number | undefined,
          contextLines: opts.contextLines as number | undefined,
        }),
      ),
    );

  addGlobalFlags(assetsCommand.command("read-lines"))
    .description("Read an exact line range from an asset's text (range capped at 2000 lines)")
    .requiredOption("--asset-id <id>", "asset id")
    .requiredOption("--start-line <n>", "first line (1-based)", parsePositiveInt)
    .requiredOption("--end-line <n>", "last line (1-based)", parsePositiveInt)
    .action(
      runAction(state, (client, opts) =>
        client.assets.readTextLines({
          assetId: opts.assetId as string,
          startLine: opts.startLine as number,
          endLine: opts.endLine as number,
        }),
      ),
    );

  const installAction = runArgAction(state, (repoUrl, client, opts, config) =>
    runInstall(client, repoUrl, {
      intoFolder: opts.intoFolder as string | undefined,
      dryRun: Boolean(opts.dryRun),
      // Permission-aware by default, like every other write: content merges
      // unless the caller explicitly asks for review. `--auto-merge` is now a
      // no-op kept for scripts that still pass it. A credential without write
      // access still gets change requests — the server falls back gracefully
      // rather than refusing.
      autoMerge: opts.requireReview !== true,
      rename: Boolean(opts.rename),
      skill: opts.skill as string | undefined,
      // commander maps `--no-sample-records` to `sampleRecords: false`.
      noSampleRecords: opts.sampleRecords === false,
      noRollback: opts.rollback === false,
      json: config.output === "json",
      githubToken: process.env.GITHUB_TOKEN,
      serverUrl: config.baseUrl,
    }),
  );

  addGlobalFlags(program.command("install"))
    .description(
      "Install a Busabase package from a GitHub repo or a local directory into this space",
    )
    .argument(
      "<source>",
      "GitHub repo URL (optionally /tree/<ref>[/<subdir>]), or a local directory / file:// URL written by `busabase-cli export`",
    )
    .option("--into-folder <name>", "target folder slug (default: the package's manifest name)")
    .option("--dry-run", "print the plan (tree, record counts, collisions) and create nothing")
    .option(
      "--auto-merge",
      "merge the package's records and docs on the spot (the default; the flag is kept so scripts that pass it keep working)",
    )
    .option(
      "--require-review",
      "leave the package's records and docs as change requests for you to approve, instead of merging them",
    )
    .option(
      "--rename",
      "install colliding items under suffixed slugs (-2, -3, …) instead of failing",
    )
    .option(
      "--skill <name>",
      "which package to install when the URL is a repository holding several (e.g. busabase/skills)",
    )
    .option(
      "--no-sample-records",
      "propose a template's sample rows for review instead of merging them (default: merged, so the app is not empty on first open)",
    )
    .option(
      "--no-rollback",
      "keep whatever a failed install created (default: it is moved to Trash)",
    )
    .addHelpText(
      "after",
      `
The URL's git ref is the version pin — a tag installs that tag's content forever,
even after the branch moves on. GITHUB_TOKEN is honored for private repos.

A local directory or a \`file://\` URL installs straight from disk instead of
GitHub — the same package \`busabase-cli export\` just wrote, useful for
authoring/testing a package before it has anywhere to be pushed. Anything that
is not an http(s):// URL is read as a local path.

Examples:
  busabase-cli install https://github.com/acme/support-kb-template
  busabase-cli install https://github.com/acme/packages/tree/v1.2.0/skills/pdf-summarizer
  busabase-cli install https://github.com/acme/support-kb-template --dry-run
  busabase-cli install https://github.com/acme/support-kb-template --into-folder support --require-review
  busabase-cli install ./support-kb-template --dry-run

Folders, Bases, their fields and their views are structure and are always created
immediately. Records, docs and app code are content: they merge on the spot too if
your credential can write to the space, and --require-review leaves them as change
requests for you to approve instead. Installing is already restricted to a space
owner/admin, so choosing to install IS the trust decision — remember that a package
can carry skills and AirApps, i.e. code your agents will run.

A TEMPLATE (a package that also carries a SKILL.md) installs as an app: its
manual lands as a Skill node, its nodes are stamped as belonging to that app, its
Base slugs are prefixed with the target folder so two templates cannot collide on
a name like "settings", and its sample rows are merged so the app is not empty
when you open it (--no-sample-records opts out). Its AirApp code and its Skill
follow the same rule as other content: live if you can write, held for review
with --require-review.

If the URL is a repository that holds several packages rather than being one,
install lists them and you pick with --skill <name>.

A package whose records carry relation values cannot be installed with
--require-review — a relation stores the ids of the records it points at, and those
exist only once the records are merged, so review would install every relation
empty. Defining a relation field with nothing linked yet does not trigger this.`,
    )
    .action(async (repoUrl: string, opts: OptionValues, cmd: Command) => {
      await installAction(repoUrl, opts, cmd);
    });

  addGlobalFlags(program.command("check"))
    .description("Check a package / Skill / template / AirApp directory against its contract")
    .argument("[dir]", "directory to check, or a repo with a templates/ subdirectory", ".")
    .option("--strict", "warnings fail too")
    .option("--as <layer>", "judge it as this layer even if it has not declared itself one")
    .option("--only <layer>", "report only this layer (package | skill | template | airapp)")
    .addHelpText(
      "after",
      `
Four things can be true of one directory and they are not four rungs of a ladder:
a package installs resources, an Agent Skill is a manual an agent reads, a template
is a directory that is both plus an explicit opt-in, and an AirApp is a node type
that ships inside a package. Each applicable layer is reported separately.

A layer that does not apply reports "-", never a tick: "not applicable" and "passed"
must not look the same.

This checks one directory. Whether a repository's catalog file is current is a
different question, answered by \`busabase-cli index --check\`.

Examples:
  busabase-cli check .
  busabase-cli check . --strict
  busabase-cli check ./templates/busa-email --only airapp`,
    )
    .action(
      runLocalArgAction((dir, opts, config) =>
        runCheck(dir, {
          strict: Boolean(opts.strict),
          as: opts.as as CheckLayer | undefined,
          only: opts.only as CheckLayer | undefined,
          json: config.output === "json",
        }),
      ),
    );

  addGlobalFlags(program.command("index"))
    .description("Build the Template Center catalog from a directory of skills")
    .argument("<dir>", "directory to scan (a checkout of the skills repository)")
    .requiredOption("--repo <owner/repo>", "repository the entries' subdirs are relative to")
    .option("--ref <ref>", "git ref the entries are read at", "main")
    .option("-o, --out <file>", "write the catalog here (default: print it)")
    .option("--check", "exit non-zero if the file on disk is not what would be written")
    .addHelpText(
      "after",
      `
Whether a skill is listed is decided by the same rules that decide how it
installs, so a card can never promise something its install does not do. A skill
that declared itself a template and did not qualify is reported with the reason
rather than silently left out.

Examples:
  busabase-cli index . --repo busabase/skills -o templates.json
  busabase-cli index . --repo busabase/skills -o templates.json --check`,
    )
    .action(
      runLocalArgAction((dir, opts, config) =>
        runIndex({
          dir,
          repo: opts.repo as string,
          ref: (opts.ref as string) || "main",
          out: opts.out as string | undefined,
          check: Boolean(opts.check),
          json: config.output === "json",
        }),
      ),
    );

  addGlobalFlags(program.command("export"))
    .description("Export a node subtree as a Busabase package directory you can push to GitHub")
    .argument("<node-slug-or-id>", "the folder/node to export")
    .requiredOption("-o, --out-dir <dir>", "output directory for the package")
    .option("--name <name>", "package name (default: reuse busabase.json, else the node slug)")
    .option("--dry-run", "list the files that would be written and write nothing")
    .option(
      "--template",
      "export as a template (an installable app): check it against the template rules and write a SKILL.md draft if the folder has no Skill node yet",
    )
    .addHelpText(
      "after",
      `
Output is deterministic: exporting twice from an unchanged space produces
byte-identical files, so a GitHub diff shows exactly what changed.

Examples:
  busabase-cli export support-kb -o ./support-kb-template
  busabase-cli export support-kb -o ./support-kb-template --name "Support KB" --dry-run
  busabase-cli export kelly-email -o ./kelly-email --template

--template makes the result installable as an APP rather than as a pile of
tables: the folder's Skill node is lifted to the package root as SKILL.md (or a
draft is written from the folder's structure for you to fill in), and anything
still missing is reported. The same directory then works both as an Agent Skill
and as something \`busabase-cli install\` can install.`,
    )
    .action(
      runArgAction(state, (nodeSlugOrId, client, opts, config) =>
        runExport(client, nodeSlugOrId, {
          outDir: opts.outDir as string,
          name: opts.name as string | undefined,
          dryRun: Boolean(opts.dryRun),
          template: Boolean(opts.template),
          json: config.output === "json",
          baseUrl: config.baseUrl,
        }),
      ),
    );

  addGlobalFlags(program.command("backup"))
    .description("Back up the active space to a full-fidelity .bbdump archive")
    .option("-o, --out-file <file>", "output archive path", "space.bbdump")
    .option(
      "--no-history",
      "drop finished change requests, reviews, comments and audit events (unfinished work is kept)",
    )
    .option("--state-only", "superseded by `busabase-cli export` — see the error text")
    .option(
      "--resume",
      "continue an interrupted backup, reusing the attachment bytes it already downloaded",
    )
    .addHelpText(
      "after",
      `
A backup is full fidelity: raw rows with their original ids, every doc body, and
every attachment's bytes, in one integrity-checked archive. Vault items and
webhook signing secrets are never written to it.

Examples:
  busabase-cli backup                                        # → ./space.bbdump
  busabase-cli backup -o ./backups/acme-2026-07-19.bbdump
  busabase-cli backup --no-history                           # current state + unfinished work

\`--no-history\` still restores completely: every record, field value, file and
permission is there. What it leaves out is the paper trail — change requests
that are already finished, their reviews and comments, and the audit log of who
did what when. Change requests still in review (or approved but unmerged) are
KEPT, because those are unfinished work rather than history.

To hand content to someone else rather than back it up, use \`busabase-cli export\`,
which writes a readable, diffable package directory you can push to GitHub.`,
    )
    .action(
      runAction(state, (client, opts, config) =>
        runBackup(client, {
          outFile: opts.outFile as string,
          includeHistory: opts.history !== false,
          resume: Boolean(opts.resume),
          stateOnly: Boolean(opts.stateOnly),
          json: config.output === "json",
          baseUrl: config.baseUrl,
          spaceId: config.spaceId,
          retries: config.retries,
          toolVersion: pkgVersion(),
        }),
      ),
    );

  addGlobalFlags(program.command("restore"))
    .description("Restore a .bbdump archive into an EMPTY space, preserving original ids")
    .argument("<file>", "path to the .bbdump archive")
    .option(
      "--resume",
      "continue a restore whose process was killed partway through (same archive, same space)",
    )
    .option("--into-folder <name>", "state-only archives only — see the error text")
    .addHelpText(
      "after",
      `
The archive's checksum is verified before a single row is written, and the target
space must be EMPTY — a restore replays original ids, so it cannot merge into a
space that already holds content. Those ids are also unique across the whole
database, not just the target space: restore only into a database where the
archive's ids have never been used before (disaster recovery into a fresh
database, or back into the space it came from after that space's own data was
removed). Restoring into a different space while the SOURCE space is still live
in the same database will fail — its rows already hold those ids.

Examples:
  busabase-cli restore ./space.bbdump
  busabase-cli restore ./backups/acme-2026-07-19.bbdump --space-id spc_123

To add content to a space that is already in use, use \`busabase-cli install\` instead.
To copy a still-live space's current content into another space, use
\`busabase-cli export\` + \`busabase-cli install\` instead of backup/restore.`,
    )
    .option("--dry-run", "verify the archive and print its contents without restoring anything")
    .action(
      runArgAction(state, (file, client, opts, config) =>
        runRestore(client, {
          file,
          resume: Boolean(opts.resume),
          intoFolder: opts.intoFolder as string | undefined,
          dryRun: Boolean(opts.dryRun),
          json: config.output === "json",
        }),
      ),
    );

  addGlobalFlags(program.command("api"))
    .description("Raw request to any /api/v1 endpoint")
    .addOption(
      new Option("--method <get|post|put|patch|delete>", "HTTP method")
        .choices(["get", "post", "put", "patch", "delete"])
        .makeOptionMandatory(),
    )
    .requiredOption("--path <p>", "path under /api/v1 (e.g. /bases) or full /api/v1 path")
    .option("--query <k=v...>", "query-string param, repeatable")
    .option("--body-json <json>", "JSON request body")
    .option("--dry-run", "print the request this would send and send nothing")
    .action(
      runAction(state, (_client, opts, config) => {
        const query = new URLSearchParams();
        for (const pair of (opts.query as string[] | undefined) ?? []) {
          const [key, ...rest] = pair.split("=");
          query.set(key, rest.join("="));
        }
        const qs = query.toString();
        const requestedPath = opts.path as string;
        if (!requestedPath.startsWith("/")) {
          throw new CliOutcomeError("VALIDATION", "--path must start with /.");
        }
        const apiPath = /^\/api\/v1(?:\/|$)/.test(requestedPath)
          ? requestedPath
          : `/api/v1${requestedPath}`;
        const path = `${apiPath}${qs ? `?${qs}` : ""}`;
        const bodyJson = opts.bodyJson as string | undefined;
        return rawFetch(
          config,
          opts.method as string,
          path,
          bodyJson ? parseJsonValue(bodyJson, "body-json") : undefined,
        );
      }),
    );

  const vault = program
    .command("vault")
    .description("Use Vault secrets and variables without printing them");
  addGlobalFlags(vault.command("run"))
    .description(
      "Run a command with named Vault values in its environment, secrets masked in its output",
    )
    .option(
      "--name <NAME[:ENV_VAR]>",
      "Vault name to inject (repeatable, or comma-separated); NAME:ENV_VAR renames it",
      collectValues,
    )
    .argument("<command...>", "the command to run, after `--`")
    .addHelpText(
      "after",
      `
Reads only the names you list (POST /api/v1/vault/runtime), puts them in the
command's environment, and relays its output with each secret replaced by
${"`<concealed>`"} (variables stay readable). Values are never printed, logged,
or written to disk, and the Busabase Agent key itself is removed from the
child's environment. That keeps it out of anything that prints its environment;
it is not a sandbox. The command runs as you and can still read your saved
credentials, so a busabase-cli it starts is signed in as you.

  busabase-cli vault run --name OPENAI_API_KEY -- python task.py
  busabase-cli vault run --name DB_URL:DATABASE_URL --name REGION -- node sync.js
  busabase-cli vault run --profile task-x --name OPENAI_API_KEY -- true   # check it resolves

Names resolve personal → Space → Agent key (most specific wins). The scope each
value came from goes to stderr, never the value. If any name does not exist or
this key cannot read it, nothing runs (exit 4) and the error does not say which;
check the names in Account Settings > Vault. Repeated misses pause the key's
Vault reads (exit 7). The command's own exit code is returned.

For agents: use this instead of reading values yourself. Do not call the Vault
API directly, print a value, or read credential files such as ~/.busabase/.env.`,
    )
    .action(async (command: string[], _opts: OptionValues, cmd: Command) => {
      const opts = cmd.optsWithGlobals();
      const mappings = parseVaultNames(opts.name as string[] | undefined);
      const config = resolveConfig(opts);
      const refreshedToken = await maybeAutoRefresh(config.baseUrl, config.apiKey);
      if (refreshedToken) config.apiKey = refreshedToken;
      state.config = config;
      assertCredentialNotExpired(config.apiKey);
      // A 429 here is the server's guess throttle, not a blip: retrying would
      // only spend the remaining budget. No retries for this one request.
      config.fetch = observeRequests(withStrictSnapshotTransport(fetch), (seen) => {
        seen.read = true;
        state.lastRequest = seen;
      });
      const [executable, ...args] = command;
      if (!executable) {
        throw new CliOutcomeError("USAGE", "vault run needs a command after `--`.");
      }
      const result = (await rawFetch(config, "POST", "/api/v1/vault/runtime", {
        names: requestedNames(mappings),
      })) as NamedRuntimeResult;
      const env = childEnvironment(process.env, mappings, result.values);
      console.error(describeSources(mappings, result.sources));
      const exitCode = await runWithValues({
        command: executable,
        args,
        env,
        secrets: valuesToConceal(result),
      });
      process.exitCode = exitCode;
    });

  // `docs list|get`, `files list|get`, `folders list|get` — the names people
  // already type, kept alive on top of the unified Node surface.
  //
  // `GET /docs`, `/files`, `/folders` and their `/{nodeId}` gets are retired, so
  // without these the three commands would simply vanish from the CLI. Each one
  // is still exactly ONE request — `/nodes?types=<type>` or `/nodes/{nodeId}` —
  // and nothing here fans out a request per row to reconstruct the old payload.
  //
  // `get` returns what it always did (plus the `type` discriminator the union
  // carries). `list` is the honest part of the change: it prints lightweight
  // summaries, because the retired lists hydrated every row (a full Doc body
  // each, a resolved Asset each, a children query per folder) and that is the
  // cost the consolidation removed. The description says so, so a reader learns
  // it from `--help` instead of from a missing field at runtime.
  for (const facade of [
    {
      group: "docs",
      type: "doc" as const,
      label: "Doc",
      detail: "body included",
      omitted: "no bodies",
    },
    {
      group: "files",
      type: "file" as const,
      label: "File",
      detail: "backing Asset included",
      omitted: "no Asset detail",
    },
    {
      group: "folders",
      type: "folder" as const,
      label: "Folder",
      detail: "direct children included",
      omitted: "no children",
    },
  ]) {
    const group =
      program.commands.find((c) => c.name() === facade.group) ??
      program.command(facade.group).description(`${facade.label} nodes`);
    addGlobalFlags(group.command("list"))
      .description(`List ${facade.label} nodes — summaries only (${facade.omitted})`)
      .addHelpText(
        "after",
        `\nOpenAPI: GET /nodes?types=${facade.type}\n  Follow up with \`${facade.group} get --node-id <id>\` for one node's full detail.`,
      )
      .action(runAction(state, (client) => client.nodes.list({ types: [facade.type] })));
    addGlobalFlags(group.command("get"))
      .description(`Get one ${facade.label} node (${facade.detail})`)
      .requiredOption("--node-id <id>", `${facade.label} node id, or a slug unique to this type`)
      .addHelpText("after", `\nOpenAPI: GET /nodes/{nodeId}?type=${facade.type}`)
      .action(
        runAction(state, (client, opts) =>
          client.nodes.get({ nodeId: opts.nodeId as string, type: facade.type }),
        ),
      );
  }

  // A new version of an existing File node — the same node, link and name, with
  // the replaced file kept in `files list-versions`. Hand-written because it
  // chains the byte upload in front of the content write (see
  // file-version-command.ts); `files list-versions` itself is generated.
  const filesGroup = program.commands.find((c) => c.name() === "files");
  if (filesGroup) {
    addGlobalFlags(filesGroup.command("upload-version"))
      .description(
        "Upload a new version of a File node (same node and link; the old file stays in its version history)",
      )
      .requiredOption("--node-id <id>", "File node id, or a slug unique to files")
      .requiredOption("--file <path>", "local file to upload as the new version")
      .option("--file-name <name>", "stored file name (default: basename of --file)")
      .option("--mime-type <mime>", "MIME type (default: inferred from extension)")
      .option("--message <text>", changeMessage("Replace the price list with the July prices"))
      .option("--require-review", "submit for review even when you could write directly")
      .addHelpText(
        "after",
        `
Use this instead of \`files create\` when a file you already published gets a
new revision (r2, v3, a fixed PDF): links and agents keep pointing at the same
node, and the earlier file stays downloadable and restorable.

Examples:
  busabase-cli files upload-version --node-id nod_123 --file ./price-list.pdf --message "Update prices for Q1"
  busabase-cli files list-versions --node-id nod_123

To make an earlier version current again, write its assetId as the node's content:
\`nodes update-content\` with --content-json '{"kind":"file","assetId":"<assetId from list-versions>"}'.

OpenAPI: GET /files/{nodeId}/versions, POST /assets/upload-urls, POST /assets/confirmations, PUT /nodes/{nodeId}/content`,
      )
      .action(
        runAction(
          state,
          (_client, opts, config) =>
            uploadFileVersion(
              {
                nodeId: opts.nodeId as string,
                message: opts.message as string | undefined,
                requireReview: Boolean(opts.requireReview),
              },
              {
                listVersions: (nodeId) =>
                  rawRequest(config, "GET", `/api/v1/files/${encodeURIComponent(nodeId)}/versions`),
                uploadAsset: () =>
                  uploadAsset(config, {
                    ...opts,
                    context: "file-node",
                  }) as Promise<UploadedVersionAsset>,
                updateContent: (nodeId, body) =>
                  rawRequest(
                    config,
                    "PUT",
                    `/api/v1/nodes/${encodeURIComponent(nodeId)}/content`,
                    body,
                  ),
              },
            ),
          "PUT",
        ),
      );
  }

  // Shared task definitions (`busabase-contract/tasks`) — the same source the MCP
  // servers build their tools from. Runs after the curated commands above (so a
  // hand-written command still wins a name collision) and before the generated
  // fallback (so a task always beats the raw endpoint command).
  registerTaskCommands(program, BUSABASE_TASKS, {
    addGlobalFlags,
    parseFieldSpecs,
    parseJsonValue,
    runAction: (handler, after) => {
      const action = runAction(state, (client, opts) => handler(client, opts));
      if (!after) return action;
      return async (opts, cmd) => {
        await action(opts, cmd);
        await after(cmd.optsWithGlobals());
      };
    },
  });

  // Fill in every remaining contract procedure as a generated command, so the CLI
  // covers the full OpenAPI surface. Runs AFTER the curated commands above so those
  // win on name collisions.
  const taskCommandDeps: PeopleTaskCommandDeps = {
    addGlobalFlags,
    parseJsonValue,
    runAction: (handler) => runAction(state, (client, opts) => handler(client, opts)),
  };
  registerPeopleTaskCommands(program, taskCommandDeps);
  registerPersonalTaskCommands(program, taskCommandDeps);
  registerGeneratedCommands(program, state);

  // Derived help — every leaf's usage line comes from its own option definitions,
  // and the root "Commands:" tree replaces commander's flat group list. Set AFTER
  // the tree is built so subcommands keep the default (per-leaf) help layout.
  for (const group of program.commands) {
    const leaves = group.commands.length > 0 ? group.commands : [group];
    for (const leaf of leaves) {
      const sig = flagSignature(leaf);
      leaf.usage(`${sig ? `${sig} ` : ""}[global flags]`);
    }
  }
  program.addHelpText(
    "after",
    () => `\n${commandsSection(program, showAllCommands)}\n${HELP_FOOTER}`,
  );
  program.configureHelp({ visibleCommands: () => [] });
  return program;
}

/** What a finished run tells its caller beyond the exit code. */
export interface RunObservation {
  /** The server the command talked to — set only when a command resolved a connection. */
  baseUrl?: string;
}

/**
 * Run the client CLI. Returns a process exit code (0 ok, 1 error). Reused by the
 * `busabase` bin, which delegates every non-`server` command here. Pass `observed`
 * to learn which server the command used (the CLI's version check compares it).
 */
export async function runCli(argv: string[], observed?: RunObservation): Promise<number> {
  const state: CliState = {};
  try {
    return await runCliWithState(argv, state);
  } finally {
    if (observed && state.config) observed.baseUrl = state.config.baseUrl;
    // stderr, after the output: stdout is what `--output json` callers parse.
    if (state.config) {
      const notice = await takeKeyExpiryNotice(keyExpiry, state.config.baseUrl);
      if (notice) console.error(notice);
    }
  }
}

async function runCliWithState(argv: string[], state: CliState): Promise<number> {
  const program = buildProgram(state);
  if (argv.length === 0) {
    program.outputHelp();
    return 0;
  }
  if (argv.includes("--help-all")) {
    console.log(renderedHelp({ showAll: true }));
    return 0;
  }
  cleanUpLegacySpaceIndexes();
  try {
    await program.parseAsync(argv, { from: "user" });
    // A command that ran fine but reached a failing verdict says so through
    // `process.exitCode` rather than by throwing. `check` reporting findings is not an
    // error — throwing would route it through the error envelope and, under `--json`,
    // put a second JSON document on stdout after the findings CI came for.
    return typeof process.exitCode === "number" ? process.exitCode : 0;
  } catch (error) {
    const json = errorOutputIsJson(state, argv);
    if (error instanceof CommanderError) {
      // commander already wrote the help text or usage error to the right stream.
      if (error.exitCode === 0) return 0;
      if (json) {
        console.log(
          JSON.stringify(
            {
              ok: false,
              code: "USAGE",
              message: error.message,
              retryable: false,
              safeToRetry: false,
            },
            null,
            2,
          ),
        );
      }
      return EXIT_CODES.USAGE;
    }
    const classified = classifyError(error, {
      request: state.lastRequest,
      intendedMethod: state.intendedMethod,
    });
    const unsupported = explainUnsupportedCommand(state, error);
    if (unsupported) {
      classified.message = unsupported.message;
      classified.hint = unsupported.hint;
    }
    // Auth failures additionally carry an agent-facing `hint`: the exact
    // recovery command for THIS connection (base URL + profile pre-filled), so
    // an agent hitting a 401 mid-task recovers without reverse-engineering the
    // stderr prose. See content/spec/cli-first-login-ux.md in apps/busabase.
    if (isExpiredAgentKey(error)) {
      // The server's message already is the recovery: extend the same key.
      classified.hint = classified.message;
    } else if (classified.code === "UNAUTHORIZED" || classified.code === "FORBIDDEN") {
      const hintConfig = state.config ?? resolveConfig({}, { strict: false });
      // The command's own contract id when it has one; otherwise resolve the last
      // request off the wire, which is the only way to name the endpoint behind a
      // curated task command (it may legitimately call several).
      const procedureId =
        state.procedureId ??
        (state.lastRequest
          ? matchRoute(state.lastRequest.method, state.lastRequest.pathname)?.id
          : undefined);
      classified.hint = authRecoveryHint(classified.code, hintConfig.baseUrl, loginTarget(), {
        procedureId,
        ...(procedureId ? requiredLevelFor(procedureId) : {}),
      });
      // A new sign-in cannot replace a rejected key that is still being read from there.
      if (classified.code === "UNAUTHORIZED" && hintConfig.envPrefix) {
        classified.hint =
          `This request used the exported \`${hintConfig.envPrefix}_*\` variables. Correct them, or ` +
          "run `busabase-cli login` to use an account of this CLI instead.";
      }
    }
    // The envelope goes to stdout because that is where a caller parsing
    // `--output json` already reads from; the prose still goes to stderr, so a
    // human sees exactly what they saw before and a pipeline sees neither twice.
    if (json) console.log(JSON.stringify(errorEnvelope(classified), null, 2));
    console.error(
      unsupported?.prose ??
        explainError(error, state.config ?? resolveConfig({}, { strict: false }), classified),
    );
    return classified.exitCode;
  }
}

/**
 * A Cloud-only command that hit a server without the route. The CLI ships
 * separately from the server, so `members …` can reach an older Busabase Cloud,
 * or the open-source / Desktop server, which has no members at all. Both answer
 * the router's 404, which on its own reads like a wrong id — say what it means
 * and where the same job can be done instead. A procedure's own NOT_FOUND (an
 * unknown invite link) is left alone: see `isRouteMissing`.
 */
function explainUnsupportedCommand(
  state: CliState,
  error: unknown,
): { message: string; hint: string; prose: string } | undefined {
  if (!isRouteMissing(error)) return undefined;
  const base = (state.config ?? resolveConfig({}, { strict: false })).baseUrl;
  if (state.procedureId === "airapps.siteSetPrimaryDomain") {
    // Primary domains shipped after custom domains: an older server has the
    // domain routes but not this one, so its 404 is not a wrong app id.
    const message = `${base} does not support primary custom domains yet (404: no such route).`;
    const hint =
      "This server predates primary domains: every custom domain bound to the website keeps serving it directly. Upgrade the server, or check again after it updates.";
    return { message, hint, prose: [message, `  ${hint}`].join("\n") };
  }
  if (
    state.procedureId === "airapps.siteAddress" ||
    state.procedureId === "airapps.siteCheckAddress" ||
    state.procedureId === "airapps.siteSetAddress" ||
    state.procedureId === "airapps.siteClearAddress"
  ) {
    const message = `${base} does not support short website addresses yet (404: no such route).`;
    const hint =
      "This server predates them: the website keeps the address it was given (`airapps site-state` shows it). Upgrade the server, or check again after it updates.";
    return { message, hint, prose: [message, `  ${hint}`].join("\n") };
  }
  if (
    state.procedureId === "spaces.create" ||
    state.procedureId === "spaceBilling.get" ||
    state.procedureId?.startsWith("spaceSettings.")
  ) {
    const message = `${base} does not support this command (404: no such route).`;
    const hint = `This is an older Busabase Cloud server, or the open-source / Desktop edition, which has one space, no join address and no plans. On Busabase Cloud, do it on the web instead: open ${base}/dashboard (space menu → New space, or Space Settings, which also has Billing).`;
    return { message, hint, prose: [message, `  ${hint}`].join("\n") };
  }
  if (state.procedureId === "members.list") {
    const message = `${base} cannot list its members yet (404: no such route).`;
    const hint =
      "This is an older Busabase Cloud server, or the open-source / Desktop edition, which has no members. Ask the person you work for who is meant; a mention or a task still takes a name or an email.";
    return { message, hint, prose: [message, `  ${hint}`].join("\n") };
  }
  if (!state.procedureId?.startsWith("members.")) return undefined;
  const web = `open ${base}/dashboard?settings=space&tab=people (avatar menu → Account Settings → Space Settings → Members)`;
  const message = `${base} does not support member invitations over the API (404: no such route).`;
  return {
    message,
    hint: `This is an older Busabase Cloud server, or the open-source / Desktop edition, which has no members. On Busabase Cloud, invite on the web instead: ${web}.`,
    prose: [
      message,
      `  • An older Busabase Cloud server: invite on the web instead — ${web}.`,
      "  • The open-source / Desktop edition: it is single-user and has no members to invite.",
      `  → Docs: ${DOCS_MEMBERS}`,
    ].join("\n"),
  };
}

/**
 * Whether a failed run should print the machine-readable envelope.
 *
 * `state.config` is set by the first command that resolves one, but a failure
 * can happen before that (an unknown option, a bad `--config` path), so the raw
 * argv is the fallback. Both spellings commander accepts are checked.
 */
function errorOutputIsJson(state: CliState, argv: string[]): boolean {
  if (state.config) return state.config.output === "json";
  const flag = argv.indexOf("--output");
  if (flag !== -1 && argv[flag + 1] === "json") return true;
  if (argv.includes("--output=json")) return true;
  return configuredOutput() === "json";
}

function renderedHelp({ showAll = false }: { showAll?: boolean } = {}): string {
  let out = "";
  showAllCommands = showAll;
  const program = buildProgram();
  program.configureOutput({
    writeOut: (str) => {
      out += str;
    },
    writeErr: () => {},
  });
  program.outputHelp();
  showAllCommands = false;
  return out;
}

/** Full root help text (what `busabase-cli --help` prints). Generated from the command tree. */
export const HELP = renderedHelp();

/**
 * Root help INCLUDING the endpoint commands a task command supersedes — what
 * `--help-all` prints. Hidden means hidden from the index, not gone: they all
 * still run, which is what this lets the surface-coverage tests assert.
 */
export const HELP_ALL = renderedHelp({ showAll: true });

/**
 * Turn a low-level transport/HTTP error into an actionable message: which host was tried, the
 * concrete next step (set a key for Cloud, point at a local server, or check connectivity), and a
 * link to the troubleshooting docs.
 */
export function explainError(
  error: unknown,
  config: ResolvedConfig,
  classified?: ClassifiedError,
): string {
  const base = config.baseUrl;
  const msg = classified?.message ?? formatErrorMessage(error);
  const status = classified?.status ?? (error as { status?: number }).status;
  const lower = msg.toLowerCase();

  let body: string;
  if (isExpiredAgentKey(error)) {
    body = msg;
  } else if (
    status === 401 ||
    (status === undefined && (lower.includes("401") || lower.includes("unauthorized")))
  ) {
    body = [
      `Unauthorized (401) from ${base}.`,
      config.apiKey
        ? "  The credential was rejected or expired — run `busabase-cli login` to sign in again (browser OAuth or an Agent key)."
        : "  This host needs sign-in. Run `busabase-cli login` (browser OAuth or an Agent key), or pass --api-key <token> / export BUSABASE_API_KEY=….",
      "  Meant to hit a local server? Add --base-url http://localhost:15419 (or export BUSABASE_BASE_URL=…).",
    ].join("\n");
  } else if (
    status === undefined &&
    (lower.includes("fetch failed") ||
      lower.includes("econnrefused") ||
      lower.includes("enotfound") ||
      lower.includes("getaddrinfo") ||
      lower.includes("network"))
  ) {
    body = [
      `Could not reach ${base}.`,
      "  • Cloud: check your internet connection and that the URL is correct.",
      "  • Local: start it with `npx -y busabase@latest server` (http://localhost:15419), then add --base-url http://localhost:15419 (or export BUSABASE_BASE_URL=…).",
      `  (underlying error: ${msg})`,
    ].join("\n");
  } else {
    body = `${msg}\n  (base URL: ${base}${config.apiKey ? ", with Agent key" : ", no Agent key"})`;
  }
  if (classified?.requestId) body += `\n  Request ID: ${classified.requestId}`;
  if (classified?.writeOutcome === "unknown") {
    body +=
      "\n  Write outcome unknown. Check the node and Change Request history before retrying; no matching history entry does not prove the write failed.";
  } else if (classified?.writeOutcome === "rejected") {
    body +=
      "\n  The server rejected this write. Correct the input or resolve the reported condition before retrying.";
  }
  return `${body}\n  → Docs: ${DOCS_TROUBLESHOOTING}`;
}
