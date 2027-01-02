import { createHash, randomUUID } from "node:crypto";
import { constants, existsSync } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { mkdir, open, opendir, realpath, rename, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import {
  type BeginChannelFilesInput,
  BeginChannelFilesInputSchema,
  type BeginChannelFilesOutput,
  CHANNEL_FILE_LIMITS,
  type ChannelFileManifestItem,
  type ChannelFilesPromptBinding,
  type ChannelFilesScope,
  ChannelFilesScopeSchema,
  type CommitChannelFilesOutput,
  type ReadChannelFileInput,
  ReadChannelFileInputSchema,
  type ReadChannelFileOutput,
  type WriteChannelFileInput,
  WriteChannelFileInputSchema,
} from "@acprouter/contract";

const PREPARATION_LEASE_MS = 15 * 60_000;
const SETTLED_RETENTION_MS = 24 * 60 * 60_000;
const DIRECTORY_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const FILE_READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const FILE_CREATE_FLAGS =
  constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;

export const supportsChannelFiles = () =>
  process.platform === "linux" && existsSync("/proc/self/fd") && Boolean(constants.O_NOFOLLOW);

export class ChannelFilesError extends Error {
  constructor(readonly code: string) {
    super(`Channel file transfer failed (${code}).`);
    this.name = "ChannelFilesError";
  }
}

export interface ChannelFileAuthority {
  /** Actual live session and outer connection identities, never peer-provided IDs. */
  session: object;
  connection: object;
  /**
   * The live session's actual working directory (the folder its agent process
   * was started in). Its transfers live in `<dir>/.buda-channel-files`, so the
   * agent can read inputs and write outputs without access beyond its own
   * folder. Defaults to the service's directory.
   */
  dir?: string;
}

const ROOT_NAME = ".buda-channel-files";
const TRANSFER_NAME = /^[a-f0-9]{32}-[a-f0-9-]{36}$/;
/** Persistent list of transfer roots in session folders, kept in the service's own root. */
const REGISTRY_NAME = "roots.json";
const REGISTRY_MAX_BYTES = 256 * 1024;

export interface ChannelFileServiceOptions {
  /** Most transfer directories one sweep removes (across all roots). */
  removalsPerSweep?: number;
  /** Most registered (not currently open) roots one sweep visits; the rest wait their turn. */
  registeredRootsPerSweep?: number;
  /** Most roots the registry remembers. */
  maxRegisteredRoots?: number;
  log?: (line: string) => void;
}

/**
 * A `.buda-channel-files` root in a session folder, remembered across restarts
 * so its retained transfers still expire after 24 hours even if no session
 * opens that folder again. Identities are decimal strings of bigint dev/ino.
 */
interface RegisteredRoot {
  /** Real path of the session folder holding the root (inside the service's directory). */
  dir: string;
  dirDev: string;
  dirIno: string;
  rootDev: string;
  rootIno: string;
  registeredAt: number;
}

/** One opened `<workdir>/.buda-channel-files`; shared by every session in that folder. */
interface TransferRoot {
  /** Real path of the working directory that holds it. */
  key: string;
  handle: FileHandle;
  /** Live transfers and in-flight operations still relying on `handle`. */
  users: number;
}

const isRegisteredRoot = (value: unknown): value is RegisteredRoot => {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.dir === "string" &&
    path.isAbsolute(item.dir) &&
    path.normalize(item.dir) === item.dir &&
    ["dirDev", "dirIno", "rootDev", "rootIno"].every(
      (key) => typeof item[key] === "string" && /^\d{1,40}$/.test(item[key] as string),
    ) &&
    typeof item.registeredAt === "number"
  );
};

interface InputFile {
  manifest: ChannelFileManifestItem;
  physicalName: string;
  handle: FileHandle;
  received: number;
}
interface ExportSnapshot {
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  handle: FileHandle;
}
interface Transfer {
  sessionId: string;
  turnId: string;
  transferId: string;
  signature: string;
  authority: ChannelFileAuthority;
  root: TransferRoot;
  directoryName: string;
  directory: FileHandle;
  inputDirectory: FileHandle;
  outputDirectory: FileHandle;
  snapshotDirectory: FileHandle;
  files: Map<string, InputFile>;
  exports: Map<string, ExportSnapshot>;
  exportedBytes: number;
  state: "receiving" | "ready" | "active" | "settled";
  expiresAt: number;
  revoked: boolean;
  queued: number;
  tail: Promise<void>;
}

const descriptorPath = (handle: FileHandle, name?: string) =>
  `/proc/self/fd/${handle.fd}${name === undefined ? "" : `/${name}`}`;

async function childDirectory(parent: FileHandle, name: string, create: boolean) {
  if (create) {
    await mkdir(descriptorPath(parent, name), { mode: 0o700 }).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      },
    );
  }
  const handle = await open(descriptorPath(parent, name), DIRECTORY_FLAGS);
  const stat = await handle.stat();
  if (!stat.isDirectory() || (create && (stat.mode & 0o777) !== 0o700)) {
    await handle.close();
    throw new ChannelFilesError("UNSAFE_DIRECTORY");
  }
  return handle;
}

async function assertRegularFile(handle: FileHandle) {
  const stat = await handle.stat({ bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw new ChannelFilesError("UNSAFE_FILE");
  return stat;
}

async function writeAll(handle: FileHandle, bytes: Buffer, offset: number) {
  let written = 0;
  while (written < bytes.length) {
    const result = await handle.write(bytes, written, bytes.length - written, offset + written);
    if (!result.bytesWritten) throw new ChannelFilesError("WRITE_FAILED");
    written += result.bytesWritten;
  }
}

function exportParts(value: string): string[] {
  const parts = value.split("/");
  if (
    parts.length > 16 ||
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        part.length > 255 ||
        part.includes("\\") ||
        part.includes(":") ||
        [...part].some((character) => {
          const code = character.charCodeAt(0);
          return code < 32 || code === 127;
        }),
    )
  )
    throw new ChannelFilesError("UNSAFE_PATH");
  return parts;
}

function outputMimeType(name: string) {
  const types: Record<string, string> = {
    csv: "text/csv",
    txt: "text/plain",
    md: "text/markdown",
    json: "application/json",
    pdf: "application/pdf",
    zip: "application/zip",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  };
  return types[path.extname(name).slice(1).toLowerCase()] ?? "application/octet-stream";
}

/** Removes only descendants of an already-open bridge-owned directory, never following links. */
async function removeOwnedTree(
  parent: FileHandle,
  name: string,
  budget = { entries: 10_000 },
  depth = 0,
) {
  if (depth > 32 || budget.entries-- <= 0) return;
  let directory: FileHandle;
  try {
    directory = await childDirectory(parent, name, false);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    await unlink(descriptorPath(parent, name)).catch(() => undefined);
    return;
  }
  try {
    for await (const entry of await opendir(descriptorPath(directory))) {
      if (budget.entries <= 0) break;
      await removeOwnedTree(directory, entry.name, budget, depth + 1);
    }
  } finally {
    await directory.close();
  }
  await rmdir(descriptorPath(parent, name)).catch(() => undefined);
}

/** Linux descriptor-relative file transport. Unsupported platforms advertise no capability. */
export class ChannelFileService {
  /** Every transfer root this service opened, by working directory real path. */
  private readonly roots = new Map<string, TransferRoot>();
  private rootLock: Promise<unknown> = Promise.resolve();
  private readonly transfers = new Map<string, Transfer>();
  /** Recently revoked transfer IDs, so a late call still learns why (bounded). */
  private readonly revokedIds = new Set<string>();
  private readonly beginnings = new Map<
    string,
    { signature: string; result: Promise<BeginChannelFilesOutput> }
  >();
  private creating = 0;
  private closed = false;
  private sweeping = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private mainKeyValue: string | undefined;
  /** Persisted roots in session folders (loaded lazily from `roots.json`). */
  private registry: RegisteredRoot[] | undefined;
  /** Where the next sweep resumes in the registry, so every entry gets its turn. */
  private registryCursor = 0;
  private readonly removalsPerSweep: number;
  private readonly registeredRootsPerSweep: number;
  private readonly maxRegisteredRoots: number;
  private readonly log: (line: string) => void;

  constructor(
    private readonly dir: string,
    private readonly authorityFor: (sessionId: string) => ChannelFileAuthority | undefined,
    private readonly now: () => number = Date.now,
    /** Working directories of the live sessions, swept for transfers an earlier process left. */
    private readonly liveDirs: () => Iterable<string> = () => [],
    options: ChannelFileServiceOptions = {},
  ) {
    this.removalsPerSweep = options.removalsPerSweep ?? 500;
    this.registeredRootsPerSweep = options.registeredRootsPerSweep ?? 64;
    this.maxRegisteredRoots = options.maxRegisteredRoots ?? 256;
    this.log = options.log ?? (() => undefined);
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), 60_000);
    this.timer.unref();
  }

  get capability() {
    return supportsChannelFiles() ? CHANNEL_FILE_LIMITS : undefined;
  }

  private currentAuthority(sessionId: string) {
    const authority = !this.closed && this.authorityFor(sessionId);
    if (!authority) throw new ChannelFilesError("SCOPE_REVOKED");
    return authority;
  }

  private check(transfer: Transfer) {
    const authority = this.currentAuthority(transfer.sessionId);
    if (
      transfer.revoked ||
      authority.session !== transfer.authority.session ||
      authority.connection !== transfer.authority.connection ||
      (authority.dir ?? this.dir) !== (transfer.authority.dir ?? this.dir) ||
      (transfer.state !== "active" && transfer.expiresAt <= this.now())
    )
      throw new ChannelFilesError("SCOPE_REVOKED");
  }

  /** Root opening, sweeping and removal never interleave, so a root is never closed in use. */
  private withRoots<T>(run: () => Promise<T>): Promise<T> {
    const result = this.rootLock.then(run);
    this.rootLock = result.catch(() => undefined);
    return result;
  }

  private async mainKey() {
    this.mainKeyValue ??= await realpath(this.dir);
    return this.mainKeyValue;
  }

  /**
   * Gets or opens (creating 0700 if needed) `<dir>/.buda-channel-files`. A new
   * root in a session folder is recorded in the registry before it is handed
   * out, so no transfer is ever created in a root a later process can't find.
   * Must run inside `withRoots`.
   */
  private async openRoot(dir: string): Promise<TransferRoot> {
    const key = await realpath(dir);
    const existing = this.roots.get(key);
    if (existing) return existing;
    const cwd = await open(key, DIRECTORY_FLAGS);
    let root: TransferRoot;
    try {
      root = { key, handle: await childDirectory(cwd, ROOT_NAME, true), users: 0 };
      if (key !== (await this.mainKey())) {
        try {
          await this.register(root, await cwd.stat({ bigint: true }));
        } catch (error) {
          // Not recorded: hand out nothing that could hold files, and leave the folder as found.
          await this.removeRootIfEmpty(key, root.handle);
          await root.handle.close().catch(() => undefined);
          throw error;
        }
      }
    } finally {
      await cwd.close();
    }
    this.roots.set(key, root);
    return root;
  }

  /** Opens (creating 0700 if needed) `<dir>/.buda-channel-files` and takes one use of it. */
  private acquireRoot(dir: string): Promise<TransferRoot> {
    return this.withRoots(async () => {
      if (this.closed) throw new ChannelFilesError("SCOPE_REVOKED");
      if (!supportsChannelFiles()) throw new ChannelFilesError("UNSUPPORTED_HOST");
      const root = await this.openRoot(dir);
      root.users += 1;
      return root;
    });
  }

  private releaseRoot(root: TransferRoot) {
    root.users -= 1;
  }

  /** The service's own root, which holds the registry; `undefined` if absent and not created. */
  private async registryRoot(create: boolean) {
    const key = await this.mainKey();
    if (!create && !this.roots.has(key) && !existsSync(path.join(key, ROOT_NAME))) return;
    return this.openRoot(key);
  }

  /** Loads the registry once; an unreadable or unsafe file counts as empty. Inside `withRoots`. */
  private async loadRegistry(): Promise<RegisteredRoot[]> {
    if (this.registry) return this.registry;
    let entries: RegisteredRoot[] = [];
    const root = await this.registryRoot(false).catch(() => undefined);
    if (root) {
      let handle: FileHandle | undefined;
      try {
        handle = await open(descriptorPath(root.handle, REGISTRY_NAME), FILE_READ_FLAGS);
        const stat = await assertRegularFile(handle);
        if (stat.uid !== BigInt(process.getuid?.() ?? -1) || stat.size > REGISTRY_MAX_BYTES)
          throw new ChannelFilesError("UNSAFE_FILE");
        const parsed = JSON.parse((await handle.readFile()).toString("utf8")) as unknown;
        const list = (parsed as { roots?: unknown } | null)?.roots;
        if (Array.isArray(list)) entries = list.filter(isRegisteredRoot);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          this.log("channel files: ignored an unreadable transfer root registry");
      } finally {
        await handle?.close();
      }
    }
    this.registry = entries;
    return entries;
  }

  /** Atomically replaces the registry (0600, never through a link); removes it when empty. */
  private async saveRegistry(entries: RegisteredRoot[]) {
    this.registry = entries;
    const root = await this.registryRoot(entries.length > 0);
    if (!root) return;
    if (!entries.length) {
      await unlink(descriptorPath(root.handle, REGISTRY_NAME)).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      return;
    }
    const temporary = `.${REGISTRY_NAME}.${randomUUID()}.tmp`;
    const handle = await open(descriptorPath(root.handle, temporary), FILE_CREATE_FLAGS, 0o600);
    try {
      await handle.writeFile(JSON.stringify({ version: 1, roots: entries }));
      await handle.sync();
      await handle.close();
      await rename(
        descriptorPath(root.handle, temporary),
        descriptorPath(root.handle, REGISTRY_NAME),
      );
    } catch (error) {
      await handle.close().catch(() => undefined);
      await unlink(descriptorPath(root.handle, temporary)).catch(() => undefined);
      throw error;
    }
  }

  /** Records a session folder's root (inside `withRoots`, before it holds any transfer). */
  private async register(root: TransferRoot, dirStat: { dev: bigint; ino: bigint }): Promise<void> {
    const mainKey = await this.mainKey();
    if (!root.key.startsWith(`${mainKey}${path.sep}`)) {
      // Never verifiable later (outside the service's folder): swept only while open.
      this.log("channel files: a transfer root outside the connector folder is not registered");
      return;
    }
    const rootStat = await root.handle.stat({ bigint: true });
    const entry: RegisteredRoot = {
      dir: root.key,
      dirDev: String(dirStat.dev),
      dirIno: String(dirStat.ino),
      rootDev: String(rootStat.dev),
      rootIno: String(rootStat.ino),
      registeredAt: this.now(),
    };
    let entries = (await this.loadRegistry()).filter((item) => item.dir !== entry.dir);
    if (entries.length >= this.maxRegisteredRoots) entries = await this.compactRegistry(entries);
    while (entries.length >= this.maxRegisteredRoots) {
      // Every remembered root still holds files: forget the oldest not open in this process.
      const victim =
        [...entries]
          .sort((a, b) => a.registeredAt - b.registeredAt)
          .find((item) => !this.roots.has(item.dir)) ?? entries[0];
      entries = entries.filter((item) => item !== victim);
      this.log(
        "channel files: transfer root registry is full; the oldest root is no longer swept after restarts",
      );
    }
    await this.saveRegistry([...entries, entry]);
  }

  /** Drops entries that fail verification and removes (and drops) empty roots. */
  private async compactRegistry(entries: RegisteredRoot[]) {
    const kept: RegisteredRoot[] = [];
    for (const entry of entries) {
      if (this.roots.has(entry.dir)) {
        kept.push(entry);
        continue;
      }
      const handle = await this.openRegisteredRoot(entry);
      if (!handle) continue;
      try {
        if ((await this.removeRootIfEmpty(entry.dir, handle)) === "kept") kept.push(entry);
      } finally {
        await handle.close().catch(() => undefined);
      }
    }
    return kept;
  }

  private async unregister(key: string) {
    const entries = await this.loadRegistry();
    if (entries.some((item) => item.dir === key))
      await this.saveRegistry(entries.filter((item) => item.dir !== key));
  }

  /**
   * Re-opens a registered root only if it is still exactly the directory this
   * service created: inside the service's folder, reached without links, a
   * 0700 directory named `.buda-channel-files` owned by this user, with the
   * recorded folder and root identities. Anything else returns `undefined`
   * and is never touched.
   */
  private async openRegisteredRoot(entry: RegisteredRoot): Promise<FileHandle | undefined> {
    let parent: FileHandle | undefined;
    let root: FileHandle | undefined;
    try {
      if (!entry.dir.startsWith(`${await this.mainKey()}${path.sep}`)) return;
      parent = await open(entry.dir, DIRECTORY_FLAGS);
      const parentStat = await parent.stat({ bigint: true });
      if (
        String(parentStat.dev) !== entry.dirDev ||
        String(parentStat.ino) !== entry.dirIno ||
        (await realpath(descriptorPath(parent))) !== entry.dir
      )
        return;
      root = await open(descriptorPath(parent, ROOT_NAME), DIRECTORY_FLAGS);
      const stat = await root.stat({ bigint: true });
      if (
        !stat.isDirectory() ||
        (stat.mode & 0o777n) !== 0o700n ||
        stat.uid !== BigInt(process.getuid?.() ?? -1) ||
        String(stat.dev) !== entry.rootDev ||
        String(stat.ino) !== entry.rootIno
      )
        return;
      const opened = root;
      root = undefined;
      return opened;
    } catch {
      return;
    } finally {
      await parent?.close().catch(() => undefined);
      await root?.close().catch(() => undefined);
    }
  }

  /**
   * Removes `<key>/.buda-channel-files` if it is empty and still the directory
   * `handle` holds. `"gone"`: empty but already removed or replaced, so there
   * is nothing of ours left to remove.
   */
  private async removeRootIfEmpty(
    key: string,
    handle: FileHandle,
  ): Promise<"kept" | "removed" | "gone"> {
    const empty = await (async () => {
      for await (const _entry of await opendir(descriptorPath(handle))) return false;
      return true;
    })().catch(() => false);
    if (!empty) return "kept";
    let cwd: FileHandle | undefined;
    try {
      cwd = await open(key, DIRECTORY_FLAGS);
      const [opened, current] = await Promise.all([
        handle.stat({ bigint: true }),
        open(descriptorPath(cwd, ROOT_NAME), DIRECTORY_FLAGS).then(async (child) => {
          try {
            return await child.stat({ bigint: true });
          } finally {
            await child.close();
          }
        }),
      ]);
      // Only ever removes the exact (empty) directory this service created.
      if (opened.dev !== current.dev || opened.ino !== current.ino) return "gone";
      await rmdir(descriptorPath(cwd, ROOT_NAME));
      return "removed";
    } catch (error) {
      // Refilled since the check: still ours, still holding files.
      if ((error as NodeJS.ErrnoException).code === "ENOTEMPTY") return "kept";
      // Already gone or replaced: nothing of ours to remove.
      return "gone";
    } finally {
      await cwd?.close();
    }
  }

  /**
   * Forgets a root nothing uses any more, removing it (and its registry entry)
   * when empty so a session's folder is left as the agent found it. Must run
   * inside `withRoots`.
   */
  private async pruneRoot(root: TransferRoot) {
    if (
      root.users > 0 ||
      this.roots.get(root.key) !== root ||
      [...this.transfers.values()].some((transfer) => transfer.root === root)
    )
      return;
    if ((await this.removeRootIfEmpty(root.key, root.handle)) === "kept") return;
    this.roots.delete(root.key);
    await root.handle.close().catch(() => undefined);
    if (root.key !== (await this.mainKey())) await this.unregister(root.key).catch(() => undefined);
  }

  private async prepared(transfer: Transfer): Promise<BeginChannelFilesOutput> {
    this.check(transfer);
    const inputDirectory = await realpath(descriptorPath(transfer.inputDirectory));
    const outputDirectory = await realpath(descriptorPath(transfer.outputDirectory));
    this.check(transfer);
    return {
      transferId: transfer.transferId,
      files: [...transfer.files.values()].map((file) => ({
        fileId: file.manifest.fileId,
        path: path.join(inputDirectory, file.physicalName),
      })),
      outputDirectory,
      expiresAt: new Date(transfer.expiresAt).toISOString(),
    };
  }

  begin(raw: BeginChannelFilesInput): Promise<BeginChannelFilesOutput> {
    const input = BeginChannelFilesInputSchema.parse(raw);
    if (!supportsChannelFiles()) throw new ChannelFilesError("UNSUPPORTED_HOST");
    const key = JSON.stringify([input.sessionId, input.turnId]);
    const signature = JSON.stringify(input.files);
    const pending = this.beginnings.get(key);
    if (pending) {
      if (pending.signature !== signature) throw new ChannelFilesError("MANIFEST_CONFLICT");
      return pending.result;
    }
    const existing = [...this.transfers.values()].find(
      (item) => item.sessionId === input.sessionId && item.turnId === input.turnId,
    );
    if (existing) {
      if (existing.signature !== signature) throw new ChannelFilesError("MANIFEST_CONFLICT");
      return this.prepared(existing);
    }
    const result = this.createTransfer(input, signature);
    this.beginnings.set(key, { signature, result });
    void result.finally(() => this.beginnings.delete(key)).catch(() => undefined);
    return result;
  }

  private async createTransfer(input: BeginChannelFilesInput, signature: string) {
    const authority = this.currentAuthority(input.sessionId);
    if (this.transfers.size + this.creating >= 2) throw new ChannelFilesError("TRANSFER_CAPACITY");
    if (new Set(input.files.map((file) => file.fileId)).size !== input.files.length)
      throw new ChannelFilesError("DUPLICATE_FILE_ID");
    if (
      input.files.reduce((sum, file) => sum + file.sizeBytes, 0) > CHANNEL_FILE_LIMITS.maxTotalBytes
    )
      throw new ChannelFilesError("TOTAL_BYTES_EXCEEDED");
    this.creating += 1;
    const handles: FileHandle[] = [];
    let root: TransferRoot | undefined;
    let owned = false;
    const transferId = randomUUID();
    const directoryName = `${createHash("sha256").update(input.sessionId).digest("hex").slice(0, 32)}-${transferId}`;
    try {
      root = await this.acquireRoot(authority.dir ?? this.dir);
      await mkdir(descriptorPath(root.handle, directoryName), { mode: 0o700 });
      const directory = await childDirectory(root.handle, directoryName, false);
      handles.push(directory);
      const inputDirectory = await childDirectory(directory, "in", true);
      handles.push(inputDirectory);
      const outputDirectory = await childDirectory(directory, "out", true);
      handles.push(outputDirectory);
      const snapshotDirectory = await childDirectory(directory, "snapshots", true);
      handles.push(snapshotDirectory);
      const files = new Map<string, InputFile>();
      for (const manifest of input.files) {
        const extension = path.extname(manifest.name);
        const suffix = /^\.[A-Za-z0-9]{1,16}$/.test(extension) ? extension : ".bin";
        const physicalName = `${manifest.fileId}-${randomUUID()}${suffix}`;
        const handle = await open(
          descriptorPath(inputDirectory, physicalName),
          FILE_CREATE_FLAGS,
          0o600,
        );
        handles.push(handle);
        await assertRegularFile(handle);
        files.set(manifest.fileId, { manifest, physicalName, handle, received: 0 });
      }
      const transfer: Transfer = {
        ...input,
        transferId,
        signature,
        authority,
        root,
        directoryName,
        directory,
        inputDirectory,
        outputDirectory,
        snapshotDirectory,
        files,
        exports: new Map(),
        exportedBytes: 0,
        state: "receiving",
        expiresAt: this.now() + PREPARATION_LEASE_MS,
        revoked: false,
        queued: 0,
        tail: Promise.resolve(),
      };
      this.check(transfer);
      this.transfers.set(transferId, transfer);
      owned = true;
      return await this.prepared(transfer);
    } catch (error) {
      if (owned) {
        // Registered: disposal owns its handles, directory and use of the root.
        const registered = this.transfers.get(transferId);
        if (registered) await this.disposeTransfer(registered);
        throw error;
      }
      await Promise.all(handles.map((handle) => handle.close().catch(() => undefined)));
      if (root) {
        await removeOwnedTree(root.handle, directoryName);
        this.releaseRoot(root);
      }
      throw error;
    } finally {
      this.creating -= 1;
    }
  }

  private transfer(input: ChannelFilesScope) {
    ChannelFilesScopeSchema.parse(input);
    const transfer = this.transfers.get(input.transferId);
    if (!transfer && this.revokedIds.has(input.transferId))
      throw new ChannelFilesError("SCOPE_REVOKED");
    if (!transfer || transfer.sessionId !== input.sessionId || transfer.turnId !== input.turnId)
      throw new ChannelFilesError("TRANSFER_UNAVAILABLE");
    this.check(transfer);
    return transfer;
  }

  private async operation<T>(input: ChannelFilesScope, run: (transfer: Transfer) => Promise<T>) {
    const transfer = this.transfer(input);
    if (transfer.queued >= 2) throw new ChannelFilesError("TRANSFER_BUSY");
    transfer.queued += 1;
    const previous = transfer.tail;
    let finish = () => {};
    transfer.tail = new Promise<void>((resolve) => {
      finish = resolve;
    });
    try {
      await previous;
      this.check(transfer);
      if (transfer.state !== "settled") transfer.expiresAt = this.now() + PREPARATION_LEASE_MS;
      const result = await run(transfer);
      this.check(transfer);
      return result;
    } finally {
      transfer.queued -= 1;
      finish();
    }
  }

  async write(raw: WriteChannelFileInput) {
    const input = WriteChannelFileInputSchema.parse(raw);
    const bytes = Buffer.from(input.data, "base64");
    if (
      bytes.toString("base64") !== input.data ||
      bytes.length > CHANNEL_FILE_LIMITS.chunkBytes ||
      createHash("sha256").update(bytes).digest("hex") !== input.sha256
    )
      throw new ChannelFilesError("INVALID_CHUNK");
    return this.operation(input, async (transfer) => {
      if (transfer.state !== "receiving") throw new ChannelFilesError("TRANSFER_ALREADY_COMMITTED");
      const file = transfer.files.get(input.fileId);
      if (!file || input.offset + bytes.length > file.manifest.sizeBytes)
        throw new ChannelFilesError("FILE_BOUNDS");
      await assertRegularFile(file.handle);
      if (input.offset < file.received && input.offset + bytes.length <= file.received) {
        const existing = Buffer.alloc(bytes.length);
        const { bytesRead } = await file.handle.read(existing, 0, bytes.length, input.offset);
        if (bytesRead !== bytes.length || !existing.equals(bytes))
          throw new ChannelFilesError("CHUNK_CONFLICT");
      } else {
        if (input.offset !== file.received) throw new ChannelFilesError("CHUNK_OFFSET");
        await writeAll(file.handle, bytes, input.offset);
        file.received += bytes.length;
      }
      return { nextOffset: file.received };
    });
  }

  async commit(input: ChannelFilesScope): Promise<CommitChannelFilesOutput> {
    return this.operation(input, async (transfer) => {
      if (transfer.state === "active" || transfer.state === "settled")
        throw new ChannelFilesError("TURN_ALREADY_STARTED");
      if (transfer.state !== "ready") {
        const buffer = Buffer.alloc(CHANNEL_FILE_LIMITS.chunkBytes);
        for (const file of transfer.files.values()) {
          const before = await assertRegularFile(file.handle);
          if (
            file.received !== file.manifest.sizeBytes ||
            before.size !== BigInt(file.manifest.sizeBytes)
          )
            throw new ChannelFilesError("INCOMPLETE_FILE");
          const hash = createHash("sha256");
          for (let offset = 0; offset < file.received; ) {
            const length = Math.min(buffer.length, file.received - offset);
            const { bytesRead } = await file.handle.read(buffer, 0, length, offset);
            if (bytesRead !== length) throw new ChannelFilesError("INCOMPLETE_FILE");
            hash.update(buffer.subarray(0, bytesRead));
            offset += bytesRead;
          }
          const after = await assertRegularFile(file.handle);
          if (before.ctimeNs !== after.ctimeNs || hash.digest("hex") !== file.manifest.sha256)
            throw new ChannelFilesError("FILE_HASH_MISMATCH");
          await file.handle.chmod(0o400);
        }
        transfer.state = "ready";
      }
      return { ...(await this.prepared(transfer)), ready: true };
    });
  }

  /**
   * Called immediately before forwarding a native prompt; a transfer can dispatch only once.
   * Call the returned function when the prompt ends. A rejected prompt has no result to export,
   * so its transfer is released then: kept, it would hold one of the computer's two slots for a day.
   */
  startPrompt(
    sessionId: string,
    binding?: ChannelFilesPromptBinding,
  ): (outcome?: "answered" | "rejected") => void {
    if (!binding) {
      if (
        [...this.transfers.values()].some(
          (item) => !item.revoked && item.sessionId === sessionId && item.state !== "settled",
        )
      )
        throw new ChannelFilesError("TRANSFER_BINDING_REQUIRED");
      return () => {};
    }
    const transfer = this.transfer({ sessionId, ...binding });
    if (transfer.state !== "ready" || transfer.queued)
      throw new ChannelFilesError("TRANSFER_NOT_READY");
    transfer.state = "active";
    return (outcome = "answered") => {
      transfer.state = "settled";
      transfer.expiresAt = this.now() + SETTLED_RETENTION_MS;
      if (outcome === "rejected") void this.disposeTransfer(transfer, true).catch(() => undefined);
    };
  }

  private async snapshot(transfer: Transfer, relativePath: string): Promise<ExportSnapshot> {
    const existing = transfer.exports.get(relativePath);
    if (existing) return existing;
    if (transfer.exports.size >= CHANNEL_FILE_LIMITS.maxFiles)
      throw new ChannelFilesError("EXPORT_COUNT_EXCEEDED");
    const parts = exportParts(relativePath);
    const opened: FileHandle[] = [];
    let parent = transfer.outputDirectory;
    let snapshot: FileHandle | undefined;
    let snapshotName: string | undefined;
    try {
      for (const segment of parts.slice(0, -1)) {
        parent = await childDirectory(parent, segment, false);
        opened.push(parent);
      }
      const source = await open(descriptorPath(parent, parts.at(-1)), FILE_READ_FLAGS);
      opened.push(source);
      const before = await assertRegularFile(source);
      const sizeBytes = Number(before.size);
      if (
        sizeBytes > CHANNEL_FILE_LIMITS.maxFileBytes ||
        transfer.exportedBytes + sizeBytes > CHANNEL_FILE_LIMITS.maxTotalBytes
      )
        throw new ChannelFilesError("EXPORT_BYTES_EXCEEDED");
      const fileId = `export_${randomUUID().replaceAll("-", "")}`;
      snapshotName = fileId;
      snapshot = await open(
        descriptorPath(transfer.snapshotDirectory, fileId),
        FILE_CREATE_FLAGS,
        0o600,
      );
      const hash = createHash("sha256");
      const buffer = Buffer.alloc(CHANNEL_FILE_LIMITS.chunkBytes);
      for (let offset = 0; offset < sizeBytes; ) {
        this.check(transfer);
        const length = Math.min(buffer.length, sizeBytes - offset);
        const { bytesRead } = await source.read(buffer, 0, length, offset);
        if (bytesRead !== length) throw new ChannelFilesError("EXPORT_CHANGED");
        hash.update(buffer.subarray(0, bytesRead));
        await writeAll(snapshot, buffer.subarray(0, bytesRead), offset);
        offset += bytesRead;
      }
      const after = await assertRegularFile(source);
      if (before.size !== after.size || before.ctimeNs !== after.ctimeNs)
        throw new ChannelFilesError("EXPORT_CHANGED");
      await snapshot.chmod(0o400);
      const name = parts.at(-1) as string;
      const result: ExportSnapshot = {
        fileId,
        name,
        mimeType: outputMimeType(name),
        sizeBytes,
        sha256: hash.digest("hex"),
        handle: snapshot,
      };
      snapshot = undefined;
      transfer.exports.set(relativePath, result);
      transfer.exportedBytes += sizeBytes;
      return result;
    } finally {
      if (snapshot) {
        await snapshot.close();
        if (snapshotName)
          await unlink(descriptorPath(transfer.snapshotDirectory, snapshotName)).catch(
            () => undefined,
          );
      }
      await Promise.all(opened.map((handle) => handle.close()));
    }
  }

  async read(raw: ReadChannelFileInput): Promise<ReadChannelFileOutput> {
    const input = ReadChannelFileInputSchema.parse(raw);
    exportParts(input.path);
    return this.operation(input, async (transfer) => {
      if (transfer.state !== "settled") throw new ChannelFilesError("TURN_NOT_SETTLED");
      const file = await this.snapshot(transfer, input.path);
      if (input.offset > file.sizeBytes) throw new ChannelFilesError("FILE_BOUNDS");
      await assertRegularFile(file.handle);
      const length = Math.min(input.length, file.sizeBytes - input.offset);
      const bytes = Buffer.alloc(length);
      const { bytesRead } = await file.handle.read(bytes, 0, length, input.offset);
      if (bytesRead !== length) throw new ChannelFilesError("SNAPSHOT_UNAVAILABLE");
      return {
        fileId: file.fileId,
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
        sha256: file.sha256,
        offset: input.offset,
        data: bytes.toString("base64"),
        eof: input.offset + bytesRead === file.sizeBytes,
      };
    });
  }

  async release(input: ChannelFilesScope) {
    const transfer = this.transfer(input);
    await this.disposeTransfer(transfer, transfer.state === "settled");
    return { released: true as const };
  }

  private async disposeTransfer(transfer: Transfer, retainDirectory = false) {
    transfer.revoked = true;
    await transfer.tail;
    if (this.transfers.get(transfer.transferId) !== transfer) return;
    this.transfers.delete(transfer.transferId);
    const handles = [
      transfer.inputDirectory,
      transfer.outputDirectory,
      transfer.snapshotDirectory,
      transfer.directory,
      ...[...transfer.files.values()].map((file) => file.handle),
      ...[...transfer.exports.values()].map((file) => file.handle),
    ];
    try {
      if (retainDirectory) {
        const settledAt = new Date(this.now());
        await transfer.directory.utimes(settledAt, settledAt);
      }
    } finally {
      await Promise.all(handles.map((handle) => handle.close().catch(() => undefined)));
      try {
        if (!retainDirectory) await removeOwnedTree(transfer.root.handle, transfer.directoryName);
      } finally {
        this.releaseRoot(transfer.root);
      }
    }
  }

  /**
   * Ends every live transfer whose authority matches at once — its session
   * ended or moved to another folder, or its outer connection closed — and
   * removes its directory, instead of leaving it writable until the next sweep.
   */
  async revoke(matches: (authority: ChannelFileAuthority) => boolean) {
    await this.endTransfers(
      [...this.transfers.values()].filter((transfer) => matches(transfer.authority)),
    );
  }

  private async endTransfers(ended: Transfer[]) {
    if (!ended.length) return;
    for (const transfer of ended) {
      this.revokedIds.add(transfer.transferId);
      if (this.revokedIds.size > 256)
        this.revokedIds.delete(this.revokedIds.values().next().value as string);
    }
    await Promise.all(ended.map((transfer) => this.disposeTransfer(transfer)));
    await this.withRoots(async () => {
      for (const root of new Set(ended.map((transfer) => transfer.root)))
        await this.pruneRoot(root);
    });
  }

  /**
   * A session left `dir` (it now runs elsewhere): also removes the released
   * transfers it kept there for a follow-up turn, which can no longer use them.
   */
  async forgetSessionDirectory(sessionId: string, dir: string) {
    const prefix = `${createHash("sha256").update(sessionId).digest("hex").slice(0, 32)}-`;
    const key = await realpath(dir).catch(() => undefined);
    await this.endTransfers(
      [...this.transfers.values()].filter(
        (transfer) => transfer.sessionId === sessionId && transfer.root.key === key,
      ),
    );
    if (!key || this.closed) return;
    // Also a folder whose transfers an earlier bridge process left behind.
    if (!this.roots.has(key) && existsSync(path.join(key, ROOT_NAME)))
      await this.acquireRoot(key).then(
        (root) => this.releaseRoot(root),
        () => undefined,
      );
    await this.withRoots(async () => {
      const root = this.roots.get(key);
      if (!root) return;
      const live = new Set([...this.transfers.values()].map((item) => item.directoryName));
      const names: string[] = [];
      try {
        for await (const entry of await opendir(descriptorPath(root.handle))) {
          if (names.length >= 1000) break;
          if (
            entry.name.startsWith(prefix) &&
            TRANSFER_NAME.test(entry.name) &&
            !live.has(entry.name)
          )
            names.push(entry.name);
        }
        for (const name of names) await removeOwnedTree(root.handle, name);
      } catch {
        // An unreadable root is left to the next sweep.
      }
      await this.pruneRoot(root);
    });
  }

  async sweep() {
    if (this.sweeping || this.closed) return;
    this.sweeping = true;
    try {
      for (const transfer of this.transfers.values()) {
        try {
          this.check(transfer);
          if (transfer.state === "active") {
            const now = new Date(this.now());
            await transfer.directory.utimes(now, now);
          }
        } catch {
          await this.disposeTransfer(transfer);
        }
      }
      // Roots this service opened (including folders a session has since
      // left) plus any a live session's folder still holds from earlier runs.
      for (const dir of new Set([this.dir, ...this.liveDirs()])) {
        if (this.closed) return;
        if (!existsSync(path.join(dir, ROOT_NAME))) continue;
        await this.acquireRoot(dir).then(
          (root) => this.releaseRoot(root),
          () => undefined,
        );
      }
      await this.withRoots(async () => {
        const budget = { removals: this.removalsPerSweep };
        await this.sweepRegistered(budget);
        const mainKey = await this.mainKey();
        // The service's own root (holding the registry) is pruned last.
        const roots = [...this.roots.values()].sort(
          (a, b) => Number(a.key === mainKey) - Number(b.key === mainKey),
        );
        for (const root of roots) {
          if (this.closed) return;
          await this.sweepRoot(root.handle, budget).catch(() => undefined);
          await this.pruneRoot(root);
        }
      });
    } finally {
      this.sweeping = false;
    }
  }

  /**
   * Sweeps roots recorded by earlier processes that no session has opened in
   * this one — found only through the registry, never by scanning the
   * workspace. Visits a bounded batch per sweep; entries that no longer verify
   * are forgotten untouched, and emptied roots are removed and forgotten.
   * Must run inside `withRoots`.
   */
  private async sweepRegistered(budget: { removals: number }) {
    const entries = await this.loadRegistry();
    const pending = entries.filter((entry) => !this.roots.has(entry.dir));
    if (!pending.length) return;
    const start = this.registryCursor % pending.length;
    const batch = [...pending.slice(start), ...pending.slice(0, start)].slice(
      0,
      this.registeredRootsPerSweep,
    );
    this.registryCursor = start + batch.length;
    const forgotten = new Set<RegisteredRoot>();
    for (const entry of batch) {
      if (this.closed) break;
      const handle = await this.openRegisteredRoot(entry);
      if (!handle) {
        forgotten.add(entry);
        this.log("channel files: forgot a registered transfer root that no longer verifies");
        continue;
      }
      try {
        await this.sweepRoot(handle, budget).catch(() => undefined);
        if ((await this.removeRootIfEmpty(entry.dir, handle)) !== "kept") forgotten.add(entry);
      } finally {
        await handle.close().catch(() => undefined);
      }
    }
    if (forgotten.size)
      await this.saveRegistry(
        (await this.loadRegistry()).filter((entry) => !forgotten.has(entry)),
      ).catch(() => undefined);
  }

  /** Removes expired bridge-owned transfer directories in one root, within `budget`. */
  private async sweepRoot(root: FileHandle, budget: { removals: number }) {
    const live = new Set([...this.transfers.values()].map((item) => item.directoryName));
    let scanned = 0;
    for await (const entry of await opendir(descriptorPath(root))) {
      if (++scanned > 1000 || budget.removals <= 0) break;
      if (live.has(entry.name) || !TRANSFER_NAME.test(entry.name)) continue;
      let directory: FileHandle | undefined;
      try {
        directory = await childDirectory(root, entry.name, false);
        const stat = await directory.stat();
        if (this.now() - stat.mtimeMs > SETTLED_RETENTION_MS) {
          budget.removals -= 1;
          await removeOwnedTree(root, entry.name);
        }
      } catch {
        // A changed or invalid entry never authorizes following a different path.
      } finally {
        await directory?.close();
      }
    }
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await Promise.allSettled([...this.beginnings.values()].map((item) => item.result));
    await Promise.all(
      [...this.transfers.values()].map((transfer) => this.disposeTransfer(transfer)),
    );
    await this.withRoots(async () => {
      const mainKey = await this.mainKey().catch(() => undefined);
      const roots = [...this.roots.values()].sort(
        (a, b) => Number(a.key === mainKey) - Number(b.key === mainKey),
      );
      for (const root of roots) await this.pruneRoot(root).catch(() => undefined);
      // Roots still holding retained transfers stay on disk for the next sweep.
      await Promise.all(
        [...this.roots.values()].map((root) => root.handle.close().catch(() => undefined)),
      );
      this.roots.clear();
    });
  }
}
