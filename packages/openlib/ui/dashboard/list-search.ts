/** How Busabase shows a list goes as far as the pages of that list, and no further. */
const LIST_SEARCH_PARAMS: readonly { pages: RegExp; params: readonly string[] }[] = [
  { pages: /^\/tasks(\/|$)/, params: ["taskLayout", "taskWeek", "taskPerson", "taskStatus"] },
  { pages: /^\/inbox$/, params: ["inboxKind"] },
  // From the list to one change request, which leads on to the next one.
  {
    pages: /^\/(change-requests$|inbox\/)/,
    params: ["changeList", "pile", "inboxPage", "inboxPageSize", "inboxItem", "changeBy"],
  },
  { pages: /^\/comments$/, params: ["commentList", "commentBy"] },
  { pages: /^\/activity$/, params: ["activityBy", "activityType", "activityTime"] },
];

/** Takes out what other lists than those of `path` were narrowed to. */
export const dropOtherLists = (search: URLSearchParams, path: string): void => {
  for (const { pages, params } of LIST_SEARCH_PARAMS) {
    if (!pages.test(path)) for (const key of params) search.delete(key);
  }
};
