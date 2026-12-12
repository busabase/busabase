/**
 * When entering a folder should be saved as this person's own choice.
 *
 * Pure and isomorphic: the dashboard shell calls it from an effect each time
 * the folder in the URL resolves.
 *
 * Two things are NOT a choice, and saving them would be wrong:
 * - Landing in the space's default folder because the person never chose one.
 *   Saving that writes their row, flips `chosen` to true, and from then on they
 *   stay in that folder even after a manager changes or clears the default.
 * - Re-opening the folder the server already has as their choice (a refresh,
 *   a bookmark). Saving it again only repeats the server's heaviest query.
 */

/** The server's folder focus, reduced to what the decision needs. */
export interface FolderFocusPersistState {
  /** The folder the server has as this person's choice; null for the whole space. */
  focusFolderId: string | null;
  chosen: boolean;
}

export interface FolderFocusPersistInput {
  /** The folder the URL is in, resolved to an id; null outside folder mode or while it loads. */
  focusFolderId: string | null;
  /** The folder this page view already decided about (saved or skipped). */
  handledFolderId: string | null;
  /**
   * The server's state: `undefined` while it loads, `null` when it is not
   * available (an older server, a failed read) — then saving goes ahead as before.
   */
  state: FolderFocusPersistState | null | undefined;
  /** The folder the landing redirect opened because the person never chose one. */
  landedDefaultFolderId: string | null;
}

export type FolderFocusPersistDecision =
  /** Nothing new to decide. */
  | "none"
  /** Decide again once the server's state has loaded. */
  | "wait"
  /** Decided: do not save (mark the folder handled). */
  | "skip"
  /** Save the folder as this person's choice (and mark it handled). */
  | "persist";

export const decideFolderFocusPersist = ({
  focusFolderId,
  handledFolderId,
  state,
  landedDefaultFolderId,
}: FolderFocusPersistInput): FolderFocusPersistDecision => {
  if (!focusFolderId || handledFolderId === focusFolderId) return "none";
  if (landedDefaultFolderId === focusFolderId) return "skip";
  if (state === undefined) return "wait";
  if (state?.chosen && state.focusFolderId === focusFolderId) return "skip";
  return "persist";
};
