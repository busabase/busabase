const AIRAPP_BASE_IFRAME_SANDBOX = [
  "allow-same-origin",
  "allow-scripts",
  "allow-forms",
  "allow-popups",
  "allow-popups-to-escape-sandbox",
];

/**
 * The signed-in workbench: the Run panel, the deployed-site view and the
 * publish preview, where a member runs their own space's app.
 *
 * `allow-modals` is here because without it the browser skips
 * `window.confirm` / `alert` / `prompt` and `confirm()` returns false at once:
 * an app's "Are you sure?" button then silently does nothing, with only a
 * console line to show for it. Busabase's HTML node preview already allows
 * modals; an AirApp is the same kind of member-authored content.
 *
 * `allow-downloads` is here for the same reason: without it the browser drops an
 * "Export" button's file, and the app cannot tell, so it reports a success while
 * nothing was saved.
 */
export const AIRAPP_PREVIEW_IFRAME_SANDBOX = [
  ...AIRAPP_BASE_IFRAME_SANDBOX,
  "allow-modals",
  "allow-downloads",
].join(" ");

/**
 * Public readers: Embed Links and public shares. Their page can be framed on a
 * third-party site, and an app shown on someone else's page must not raise
 * blocking dialogs over it, so no `allow-modals`. These surfaces are read-only,
 * so the confirm-before-write case does not arise there. No `allow-downloads`
 * either: a page a stranger opened must not put files on their computer.
 */
export const AIRAPP_PUBLIC_IFRAME_SANDBOX = AIRAPP_BASE_IFRAME_SANDBOX.join(" ");
