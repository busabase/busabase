/** Set once this browser has shown the "you're in a folder" tip. */
export const FOLDER_MODE_INTRO_STORAGE_KEY = "busabase.folderMode.introSeen.v1";

/**
 * Claim the one-time folder-mode tip for this browser: `true` exactly once —
 * the first call that finds the flag unset, which also sets it. Storage that
 * throws (private browsing, storage disabled) answers `false`: no tip beats a
 * tip on every single entry.
 */
export const claimFolderModeIntro = (): boolean => {
  try {
    if (window.localStorage.getItem(FOLDER_MODE_INTRO_STORAGE_KEY)) return false;
    window.localStorage.setItem(FOLDER_MODE_INTRO_STORAGE_KEY, "1");
    return true;
  } catch {
    return false;
  }
};
