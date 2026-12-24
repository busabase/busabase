import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { assertValidProfileName, busabaseDir, writePrivateFile } from "./config-file.js";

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
}

/** What `resume_code` reads now: "the one saved on this machine", not a secret. */
export const PENDING_RESUME_CODE = "pending";

/** One per profile, so signing in a second account does not lose the first one's link. */
export const pendingLoginPath = (profile?: string): string => {
  if (profile) assertValidProfileName(profile);
  return join(busabaseDir(), profile ? `pending-login.${profile}.json` : "pending-login.json");
};

export const savePendingLogin = (pending: PendingLogin, profile?: string): void =>
  writePrivateFile(pendingLoginPath(profile), `${JSON.stringify(pending)}\n`);

/** `null` when there is none, or the file is not one this CLI wrote. */
export const readPendingLogin = (profile?: string): PendingLogin | null => {
  let raw: Partial<PendingLogin> | null;
  try {
    raw = JSON.parse(readFileSync(pendingLoginPath(profile), "utf8")) as Partial<PendingLogin>;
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

export const clearPendingLogin = (profile?: string): void =>
  rmSync(pendingLoginPath(profile), { force: true });
