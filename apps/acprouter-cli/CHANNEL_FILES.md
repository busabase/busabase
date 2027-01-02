# Channel file bridge v1

The bridge transfers a Channel message's verified files into the configured native workspace and snapshots explicitly exported result files. Codex and Claude Code continue to speak their existing ACP protocol. Custom methods terminate at the CLI; they are not forwarded to the wrapped adapter.

The bridge currently advertises `_meta.channelFiles` on native `session/new` and `session/load` responses only on Linux with `/proc/self/fd`. It deliberately advertises no capability on other platforms. Text, supported inline images, and inline textual attachments do not require this extension. A missing capability must produce an explicit unsupported-file result rather than a false successful upload.

## Capability and limits

`@acprouter/contract` exports all request and response schemas, `CHANNEL_FILE_METHODS`, and `CHANNEL_FILE_LIMITS`.

```json
{
  "version": 1,
  "maxFiles": 10,
  "maxFileBytes": 20971520,
  "maxTotalBytes": 52428800,
  "chunkBytes": 262144
}
```

Each direction permits at most ten files, twenty MiB per file, and fifty MiB total. The CLI holds at most two transfers at once and at most two queued operations per transfer. File hashing, writes, export snapshots, and reads use bounded chunks rather than materializing complete files in memory. These copy-buffer limits do not constitute a fixed process RSS guarantee; JSON framing, the SDK, and the native process have separate memory use.

## Request sequence

1. Prepare the authorized native session and reserve the Buda turn under its existing lease and intent fence.
2. Send `_buda/channel_files/begin` with `sessionId`, `turnId`, and ordered `files`. Every manifest item contains `fileId`, display `name`, `mimeType`, `sizeBytes`, and SHA-256 `sha256`.
3. The response gives an opaque `transferId`, a private native input path per `fileId`, the private `outputDirectory`, and `expiresAt`. An empty manifest prepares an export-only turn.
4. Send `_buda/channel_files/write` with the session/turn/transfer scope, `fileId`, exact byte `offset`, canonical base64 `data`, and the SHA-256 of that chunk. The response contains `nextOffset`. Retrying exactly the same chunk is safe; conflicting or skipped offsets are refused.
5. Send `_buda/channel_files/commit` with the scope. It verifies every file's length and hash before returning `ready: true` with the prepared paths. Missing or corrupt files prevent the whole prompt from being sent.
6. Send the ordinary ACP `session/prompt` with `_meta.channelFiles: {turnId, transferId}`. Put the input paths and output directory in the trusted attachment instructions. The CLI accepts this transfer for one prompt only. Missing, stale, uncommitted, or repeated bindings cannot dispatch a native prompt.
7. When the prompt settles, send `_buda/channel_files/read` with the scope, a relative export `path`, byte `offset`, and `length` no larger than the advertised chunk size. The first read makes an immutable snapshot and returns `fileId`, `name`, `mimeType`, `sizeBytes`, full-file `sha256`, canonical base64 `data`, `offset`, and `eof`. Later reads use that snapshot even if the original export changes.
8. Verify and save the complete output in Buda's attachment storage before attempting provider delivery. Then send `_buda/channel_files/release` with the scope to close its handles, invalidate RPC access, and release live transfer capacity. A settled turn's files remain on the host for twenty-four hours so the next native turn can still read its prior staged paths. File or delivery recovery must not invoke a new native prompt.

`[send:report.csv]` names are relative to this turn's output directory. Absolute workspace paths, arbitrary URLs, and ordinary ACP resource links do not authorize bridge reads. The Channel's UI must never expose private native paths or transfer metadata as its attachment fallback.

## Authority and generation

Every consumer request rechecks the current Router identity and verifies that the native session belongs to the exact consumer key and Agent. File relay is allowed only through the current machine bridge connection that negotiated the session capability. Another consumer key belonging to the same Agent cannot read the session's files.

The CLI additionally binds each transfer to actual live session and outer connection object identities. Replacing a bridge connection invalidates old transfer handles, including when the same native session ID is loaded again. Reconnecting does not replay the original prompt. An old CLI, unbound session, remote ACP backend without this capability, or replaced source produces an explicit failure.

## Filesystem boundaries

Only the locally configured `dir` and the folder the host chose for a session decide where files go. Each transfer lives in `<session folder>/.buda-channel-files` (the configured `dir` for sessions without a folder of their own), so the agent reads inputs and writes outputs inside its own working folder. The bridge creates private, random transfer directories there; display filenames never choose their physical input paths. Existing registry-only spawning and empty remote MCP/additional-directory configuration remain in force.

Linux directory operations are anchored to already-open directory descriptors through `/proc/self/fd`, and every user-selected path segment is opened with `O_DIRECTORY`/`O_NOFOLLOW`. Final files are opened with `O_NOFOLLOW`, checked with `fstat`, and must be ordinary files with one link. Exported files are copied into a private snapshot and their size/change time are checked across the copy. Parent traversal, absolute paths, symbolic links, hardlinks, device files, and missing exports are rejected. This is not implemented as a one-time `realpath` check followed by an unconfined pathname read.

The host and its native workspace tools are trusted to execute the chosen Agent; this bridge is not an OS sandbox for a malicious local process running as that same user.

## Lifetime and failure handling

Preparation expires after fifteen minutes without progress. Active native turns retain their transfer and refresh the directory heartbeat. Normal release of a settled turn invalidates its RPC handle and frees capacity while refreshing the directory's retention timestamp; host files remain readable by native follow-up tools until twenty-four-hour cleanup. Uncommitted preparation, revoked generations, and unreleased sessions disposed on CLI shutdown can be deleted immediately. A periodic bounded sweep removes expired released directories and old bridge-owned directories left after a process crash, including after a CLI restart, without following links or deleting other workspace content.

### Transfer root registry (cleanup after a restart)

Transfer roots in session folders are remembered in `<dir>/.buda-channel-files/roots.json`, so their files still expire after twenty-four hours when, after a restart, no session ever opens that folder again. The sweep never scans the workspace to discover roots; it only visits the configured `dir`, live sessions' folders, roots opened by this process, and registry entries.

- **Registered before use.** A new root in a session folder is recorded (with the real path and `dev`/`ino` of both the folder and the root) before the bridge creates any transfer directory in it. A crash after that point still leaves a root the next process finds; a crash between creating the root and recording it can leave only an empty root.
- **Written safely.** The registry is replaced atomically (exclusive `O_NOFOLLOW` temporary file, mode `0600`, `fsync`, rename) and read with `O_NOFOLLOW` as a single-link regular file owned by the current user, at most 256 KiB. An unreadable file counts as empty.
- **Verified before every use.** An entry is swept only if its folder is strictly inside the real path of `dir`, opens with `O_DIRECTORY`/`O_NOFOLLOW` and has the recorded identity and real path, and its `.buda-channel-files` opens the same way, is a `0700` directory owned by the current user, and has the recorded identity. Any entry that fails (swapped for a link, replaced, moved outside, permissions changed, deleted) is forgotten without touching anything.
- **Same rules, bounded.** Verified roots are swept with the same twenty-four-hour retention and live-transfer exclusions as any other root. One sweep removes at most 500 transfer directories in total and visits at most 64 registered roots (rotating through the rest on later sweeps). A root that becomes empty is removed and its entry deleted; when no entry is left the registry file is removed too.
- **Bounded size.** The registry keeps at most 256 roots. When full, entries that no longer verify and empty roots are dropped first; if every root still holds files, the oldest one not open in this process is forgotten and a local log line records it.

No file chunk is written to the normal ACP event journal. Buda should store attachment references and hashes, and distinguish preparation failure, execution-unknown, saved output, and delivery-unknown. A cancellation or missing acknowledgement does not prove that native tool side effects were rolled back.

## Verification

- `pnpm --filter @acprouter/cli exec vitest run src/daemon/channel-files-registry.integration.test.ts` covers cleanup after a restart when no session reopens a folder, registry entries that no longer verify (swapped links, a replaced directory, a non-private root, a folder outside `dir`), batched sweeps, registry bounds, and a crash between recording a root and creating its first transfer.
- `pnpm --filter @acprouter/cli exec vitest run src/daemon/channel-files.integration.test.ts` exercises real filesystem writes, hashes, snapshots, expiry, capacity, traversal, link rejection, and replacement of a pathname while the original directory descriptor remains open.
- `pnpm --filter @acprouter/core exec vitest run src/domains/agents/logic/channel-files.integration.test.ts` exercises both production WebSocket handlers, Router credentials, migrated PGlite storage, the real CLI, a real stdio subprocess, and exact random binary file round trips. It also covers a foreign consumer, replaced bridge generation, incomplete transfer, and a legacy CLI whose text prompts still work.

The deterministic stdio fixture is not evidence that a real paid model understands every file format. Real Codex/Claude Code and live provider acceptance are separate checks in the owning Channel change.
