/**
 * Where a page is now that used to be somewhere else, or null.
 *
 * Until the end of 2026 the Inbox had a tab for each state of a change request and
 * one for mentions. Links to them are in mails, in notifications and in chats, and
 * the server still sends that form, because the phone apps that are out there know
 * no other. One change request has always been, and stays, at `/inbox/<id>`, with
 * the list it was opened from; `/change-requests/<id>` is only what somebody may
 * guess.
 */
export const movedTo = (href: string): string | null => {
  const [address = "", hash] = href.split("#", 2);
  const [path = "", query] = address.split("?", 2);
  const place = hash ? `#${hash}` : "";
  const oneChange = /^\/change-requests\/(.+)$/.exec(path);
  if (oneChange) return `/inbox/${oneChange[1]}${query ? `?${query}` : ""}${place}`;
  if (!/^\/inbox(\/|$)/.test(path)) return null;
  const params = new URLSearchParams(query);
  const view = params.get("view") ?? "";
  params.delete("view");
  const isList = path === "/inbox";
  if (view === "mentions") {
    params.set("commentList", view);
    return isList ? `/comments?${params}${place}` : null;
  }
  if (["review", "changes", "created", "approved", "merged", "rejected"].includes(view)) {
    params.set("changeList", view);
    return `${isList ? "/change-requests" : path}?${params}${place}`;
  }
  return null;
};
