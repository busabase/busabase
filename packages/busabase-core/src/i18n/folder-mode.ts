import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

const en = {
  /** Sidebar header trigger's accessible name; `{name}` is the folder. */
  selectorLabel: "Folder: {name}. Switch folder",
  mine: "Mine",
  minePinned: "Pinned",
  mineActive: "You work here",
  mineRecent: "Recent",
  mineDefault: "Team default",
  allFolders: "All folders",
  backToSpace: "Back to all of {space}",
  backToSpaceFallback: "Back to the whole space",
  switchSpace: "Switch space",
  /** Pinned "home" row inside a folder. */
  folderHome: "Folder home",
  /** "•••" action that narrows the sidebar to a folder. */
  enter: "Enter",
  /** Chip shown after following a link out of the folder. */
  returnTo: "Back to {name}",
  dismissReturn: "Dismiss",
  setDefault: "Set as new members' folder",
  clearDefault: "Stop opening new members here",
  defaultSet: "New members will start in this folder",
  defaultCleared: "New members will start with the whole space",
  defaultFailed: "Could not change the new members' folder. Try again.",
  notFound: "That folder is gone or you can't open it, so the whole space is shown.",
  /** A folder whose parent the person cannot see: the tree cannot show it. */
  opensAsPage:
    "This folder sits inside one you can't open, so it opens as a page in the whole space.",
  /** One-time tip the first time this browser enters folder mode; `{name}` is the folder. */
  introToast:
    "You're in {name}. Click the top-left corner to switch folders or go back to the whole space.",
  /** Search dialog scope line; `{name}` is the folder. */
  searchingIn: "Searching in {name}",
  searchWholeSpace: "Search the whole space",
  emptyFolder: "This folder is empty.",
  /** The Workspace filter's first option inside a folder (the tree). */
  thisFolder: "This folder",
  /** Folder-scoped empty states for the other filters; `{name}` is the folder. */
  emptyRecent: "Nothing in {name} opened recently.",
  emptyShared: "Nothing in {name} is shared publicly.",
  emptyApps: "No apps in {name}.",
  emptySkills: "No skills in {name}.",
  /** Folder chip hint in agent chats; `{name}` is the folder. */
  agentContextHint:
    "Your agent will work in {name}: new pages go here, and it looks for playbooks here first.",
};
type Messages = { [K in keyof typeof en]: string };

export const folderModeMessages: Record<CoreLocale, Messages> = localizedCopy(
  "folder-mode:folderModeMessages",
  en,
);

/** `{key}` substitution for the strings above. */
export const fillFolderModeCopy = (template: string, values: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (match, key: string) => values[key] ?? match);
