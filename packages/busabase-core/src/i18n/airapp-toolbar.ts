import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

type AirAppToolbarMessages = {
  menu: string;
  menuShort: string;
  deployedSite: string;
  viewingMode: string;
  openInNewTab: string;
  browserLogs: string;
  onlineLogs: string;
  moreActions: string;
  publish: string;
  publishUpdate: string;
  published: string;
  publicationActions: string;
  refreshPage: string;
  unpublish: string;
  unpublishTitle: string;
  unpublishDescription: string;
  unpublishDone: string;
  unpublishedHint: string;
  stalePreviewHint: string;
};

/** The preview menu is an action entry, independent of the app’s current engine. */
export const airAppToolbarMessages: Record<CoreLocale, AirAppToolbarMessages> = localizedCopy(
  "airapp-toolbar:airAppToolbarMessages",
  {
    menuShort: "Preview",
    menu: "Preview & publish",
    deployedSite: "Deployed Site",
    viewingMode: "Viewing mode",
    openInNewTab: "Open in new tab",
    browserLogs: "Browser logs",
    onlineLogs: "Online logs",
    moreActions: "More actions",
    publish: "Publish",
    publishUpdate: "Publish update",
    published: "Published",
    publicationActions: "Publication actions",
    refreshPage: "Refresh page",
    unpublish: "Unpublish",
    unpublishTitle: "Unpublish this website?",
    unpublishDescription:
      "Visitors will no longer be able to open the public website. Your files and private preview stay available, and you can publish again later.",
    unpublishDone: "The website is unpublished.",
    unpublishedHint:
      "The latest AirApp changes are not live yet. Choose Publish update to review them.",
    stalePreviewHint:
      "This website preview is out of date. Publish update prepares the latest AirApp for review.",
  },
);
