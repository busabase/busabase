import { isPendingSignInCallback } from "~/auth/oauth";

interface SystemPathEvent {
  path: string;
  initial: boolean;
}

/** `null` keeps the current screen: the running sign-in already has this link. */
export function redirectSystemPath({ path }: SystemPathEvent): string | null {
  return isPendingSignInCallback(path) ? null : path;
}
