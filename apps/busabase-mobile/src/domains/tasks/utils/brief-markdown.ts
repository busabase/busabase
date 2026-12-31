import { fill } from "busabase-core/domains/tasks/utils/task-view";
import { LOCAL_SPACE_SEGMENT } from "busabase-core/node-skill-url";
import { typedMarkdown, writeOutMarkdownDrawings } from "openlib/utils/markdown-preview";
import type { BusabaseConnection } from "~/connection/types";
import { promptHost } from "~/domains/workspace/utils/page-agent-prompts";
import type { CoreMessages } from "~/i18n/messages";

type DrawingWords = Pick<
  CoreMessages["tasks"],
  "drawing" | "drawingOnWeb" | "namedDrawing" | "namedDrawingOnWeb"
>;

/** The same task on the web; `null` in the shared demo, which has no page to open. */
export const taskWebUrl = (
  connection: Pick<BusabaseConnection, "mode" | "serverUrl" | "selectedSpace">,
  taskId: string,
): string | null => {
  const host = promptHost(connection);
  return host?.origin
    ? `${host.origin.replace(/\/+$/, "")}/dashboard/${host.spaceId ?? LOCAL_SPACE_SEGMENT}/tasks/${taskId}`
    : null;
};

/** A brief for the phone: it cannot draw a diagram, so each one links to where it is drawn. */
export const briefMarkdown = (text: string, url: string | null, words: DrawingWords): string => {
  const [plain, named] = url
    ? [words.drawingOnWeb, words.namedDrawingOnWeb]
    : [words.drawing, words.namedDrawing];
  const written = writeOutMarkdownDrawings(text, (title) => {
    const label = title ? fill(named, { title: title.replace(/[[\]\\]/g, "") }) : plain;
    return url ? `[${label}](${url})` : label;
  });
  return typedMarkdown(written);
};
