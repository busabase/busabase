import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  assertValidProfileName,
  busabaseDir,
  currentProfileName,
  DEFAULT_PROFILE,
  isMultiProfile,
  profilePath,
  type TargetSelector,
  writePrivateFile,
} from "./config-file.js";

/**
 * The device sign-in `login --no-wait` started and `login --resume` finishes.
 *
 * The device code can claim the API key once the user approves, so it is a credential in
 * waiting. It used to be printed for the agent to copy back into the second command, which put
 * it in the model's context and in the transcript. It now stays in an owner-only file beside the
 * saved credentials; the output carries {@link PENDING_RESUME_CODE} instead, so guides written
 * for `--resume-code <resume_code>` keep working word for word.
 */
export interface PendingLogin {
  /** The server that issued the code — the only one it may ever be sent to. */
  baseUrl: string;
  deviceCode: string;
  intervalSeconds: number;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** What the person opens, to be shown again while they have not approved. */
  approval?: { url: string; code: string };
}

/** What `resume_code` reads now: "the one saved on this machine", not a secret. */
export const PENDING_RESUME_CODE = "pending";

/** One per profile or explicit credential file, so signing in a second account does not lose the first one's link. */
export const pendingLoginPath = (target?: TargetSelector): string => {
  if (target?.config) {
    const id = createHash("sha256").update(resolve(target.config)).digest("hex");
    return join(busabaseDir(), `pending-login-config.${id}.json`);
  }
  const profile = target?.profile;
  if (profile) assertValidProfileName(profile);
  return join(busabaseDir(), profile ? `pending-login.${profile}.json` : "pending-login.json");
};

export const savePendingLogin = (pending: PendingLogin, target?: TargetSelector): void =>
  writePrivateFile(pendingLoginPath(target), `${JSON.stringify(pending)}\n`);

/** `null` when there is none, or the file is not one this CLI wrote. */
export const readPendingLogin = (target?: TargetSelector): PendingLogin | null => {
  let raw: Partial<PendingLogin> | null;
  try {
    raw = JSON.parse(readFileSync(pendingLoginPath(target), "utf8")) as Partial<PendingLogin>;
  } catch {
    return null;
  }
  if (
    typeof raw?.baseUrl !== "string" ||
    typeof raw.deviceCode !== "string" ||
    typeof raw.intervalSeconds !== "number" ||
    typeof raw.expiresAt !== "number"
  ) {
    return null;
  }
  return raw as PendingLogin;
};

export const clearPendingLogin = (target?: TargetSelector): void =>
  rmSync(pendingLoginPath(target), { force: true });

/**
 * A sign-in started while there was only one account names no account, and that account
 * became `default` if a second one was added before the user approved. Hand the waiting
 * sign-in to `default` and return its credential file, so the command already printed still
 * finishes the account it was started for. The active account's own waiting sign-in goes first.
 */
export function claimSingleAccountLogin(): string | undefined {
  const unnamed = pendingLoginPath();
  if (!isMultiProfile() || !existsSync(unnamed)) return;
  if (existsSync(pendingLoginPath({ config: profilePath(currentProfileName()) }))) return;
  const config = profilePath(DEFAULT_PROFILE);
  renameSync(unnamed, pendingLoginPath({ config }));
  return config;
}
