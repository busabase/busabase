import type { FolderBodyFormat } from "busabase-contract/domains/folder/types";
import type { NodeVO } from "busabase-contract/types";
import { markdownPreviewSource } from "openlib/utils/markdown-preview";
import { useLayoutEffect, useRef, useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { useResolvedAssetBody } from "../../assets/hooks/asset-content-url-context";
import { HtmlPreviewSurface } from "../../rich-node/components/html-detail-view";
import { mdComponents } from "./field-preview";
import { LazyStreamdown } from "./lazy-streamdown";
import { usePreviewFullscreen } from "./preview-fullscreen";

// The collapsed height is `max-h-72` (18rem), the same point a long Markdown
// field folds at in a record, so the two surfaces fold alike.
const COLLAPSED_MAX_HEIGHT_PX = 288;

interface Props {
  body: string;
  bodyFormat: FolderBodyFormat;
  /** The folder itself — names the HTML frame for assistive tech. */
  node: NodeVO;
}

/**
 * A folder's optional readme, shown above its children. Read-only: the readme
 * is written through `PUT /nodes/{id}/content` (`kind: "folder"`, with
 * `bodyFormat: "html"` for an HTML page), by an agent or the API.
 */
export function FolderReadme({ body: storedBody, bodyFormat, node }: Props) {
  const messages = useCoreI18n();
  const body = useResolvedAssetBody(storedBody);
  return (
    <section
      aria-label={messages.nodeDetail.folderReadme}
      className="mb-6"
      data-readme-format={bodyFormat}
      data-testid="folder-readme"
    >
      <p className="mb-2 font-medium text-muted-foreground text-xs">
        {messages.nodeDetail.folderReadme}
      </p>
      {bodyFormat === "html" ? (
        <HtmlReadme node={node} source={body} />
      ) : (
        <MarkdownReadme body={body} />
      )}
    </section>
  );
}

/**
 * A readme given a whole tab rather than a slot above a list — a Skill's
 * `README.html` / `README.md`. Same two renderers as a folder readme, so an
 * HTML readme looks identical in both places; here the HTML frame fills the
 * tab and Markdown reads at full length instead of folding.
 */
export function ReadmePage({
  allowScripts,
  body: storedBody,
  format,
  node,
}: {
  /** See `HtmlPreviewFrame`. */
  allowScripts?: boolean;
  body: string;
  format: FolderBodyFormat;
  /** The node the readme belongs to — names the HTML frame for assistive tech. */
  node: NodeVO;
}) {
  const body = useResolvedAssetBody(storedBody);
  const fullscreenState = usePreviewFullscreen();
  if (format === "html") {
    return (
      <div className="h-full min-h-[28rem] overflow-hidden" data-readme-format="html">
        <HtmlPreviewSurface
          allowScripts={allowScripts}
          fullscreenState={fullscreenState}
          node={node}
          source={body}
        />
      </div>
    );
  }
  return (
    <div className="mx-auto w-full max-w-3xl px-6 py-6" data-readme-format="markdown">
      <ReadmeMarkdown body={body} />
    </div>
  );
}

function ReadmeMarkdown({ body }: { body: string }) {
  return (
    <div className="min-w-0 break-words text-sm leading-7 [word-break:break-word] [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
      <LazyStreamdown components={mdComponents}>{markdownPreviewSource(body)}</LazyStreamdown>
    </div>
  );
}

/**
 * An HTML readme in the same sandboxed frame an HTML node uses, at the fixed
 * height Home's welcome card gives an HTML page. The page scrolls inside the
 * frame; its height cannot be measured from out here.
 */
function HtmlReadme({ node, source }: { node: NodeVO; source: string }) {
  const fullscreenState = usePreviewFullscreen();
  return (
    <div className="h-[28rem] overflow-hidden rounded-xl border bg-card" data-folder-readme-html="">
      <HtmlPreviewSurface fullscreenState={fullscreenState} node={node} source={source} />
    </div>
  );
}

/**
 * Whether it folds is measured, not guessed from the text: one embedded image
 * is taller than a dozen lines of prose, and it only takes its height once it
 * has loaded — hence the ResizeObserver rather than a one-off check.
 */
function MarkdownReadme({ body }: { body: string }) {
  const messages = useCoreI18n();
  const contentRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const measure = () => setOverflows(content.scrollHeight > COLLAPSED_MAX_HEIGHT_PX + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const collapsed = overflows && !expanded;
  return (
    <div className="rounded-xl border bg-card px-5 py-4">
      <div
        className={
          collapsed
            ? "max-h-72 overflow-hidden [mask-image:linear-gradient(180deg,#000_72%,transparent)]"
            : undefined
        }
        data-collapsed={collapsed ? "true" : "false"}
      >
        <div ref={contentRef}>
          <ReadmeMarkdown body={body} />
        </div>
      </div>
      {overflows ? (
        <button
          aria-expanded={expanded}
          className="mt-2 text-primary text-xs underline-offset-2 hover:underline"
          onClick={() => setExpanded((current) => !current)}
          type="button"
        >
          {expanded
            ? messages.nodeDetail.folderReadmeShowLess
            : messages.nodeDetail.folderReadmeShowMore}
        </button>
      ) : null}
    </div>
  );
}
