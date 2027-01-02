// Some native agents render the explicit send marker as a Markdown link.
// Only normalize a plain basename. A path or URL never grants read access.
const link = /\[[^[\]\r\n]{0,255}\]\(send:([^/\\:[\]()\p{Cc}]{1,255})\)/gu;
export function normalizeChannelFileLinks(text: string): string {
  return text.replace(link, (original, name: string) =>
    name === "." || name === ".." || name.trim() !== name ? original : `[send:${name}]`,
  );
}

/** Hold only a possible incomplete link across streamed text deltas. */
export function channelFileLinkStream() {
  let pending = "";
  return {
    push(chunk: string) {
      const text = pending + chunk;
      pending = "";
      const start = text.lastIndexOf("[");
      if (start >= 0 && text.length - start <= 519) {
        const tail = text.slice(start);
        const close = tail.indexOf("]");
        const suffix = tail.slice(close + 1);
        if (
          !tail.startsWith("[send:") &&
          (close === -1 ||
            "(send:".startsWith(suffix) ||
            (suffix.startsWith("(send:") && !suffix.includes(")")))
        )
          pending = tail;
      }
      return normalizeChannelFileLinks(text.slice(0, text.length - pending.length));
    },
    flush() {
      const tail = pending;
      pending = "";
      return tail;
    },
  };
}
