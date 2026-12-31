"use client";

import { Dialog, DialogTitle } from "kui/dialog";
import { type MarkdownDrawing, markdownDrawingTitle } from "openlib/utils/markdown-preview";
import {
  createContext,
  type ReactNode,
  type SyntheticEvent,
  useContext,
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
} from "react";
import { useCoreI18n } from "../../../i18n";
import { drawMermaid, isDarkTheme } from "../helpers/mermaid-svg";
import { PICTURE_FONT, type SvgPicture, svgPicture } from "../helpers/svg-picture";
import { DialogContent } from "./localized-dialog-content";

/** A picture in a link leads where the link does. */
export const InsideLink = createContext(false);

/** What is behind a picture, such as a card that opens on a click, is not meant. */
const keepHere = (event: SyntheticEvent) => event.stopPropagation();

/** The whole drawing where it fits. Never below its own size: its words have to stay readable. */
const largeDrawing = ({ width, height }: { width: number; height: number }) => {
  const fits = `min(90vw, ${Math.round((width / height) * 80)}vh, ${Math.round(width * 1.6)}px)`;
  return { width: `max(${Math.round(width)}px, ${fits})`, height: "auto", maxHeight: "none" };
};

interface MarkdownPictureProps {
  alt: string;
  src: string;
  title?: string;
  className?: string;
  /** A drawing stays sharp at any size, so it opens larger than it is. */
  drawing?: { width: number; height: number };
  onError?: () => void;
}

/** A picture in a text. It takes no more room than the text gives it, and opens large. */
export function MarkdownPicture({
  alt,
  src,
  title,
  className = "",
  drawing,
  onError,
}: MarkdownPictureProps) {
  const messages = useCoreI18n();
  const inLink = useContext(InsideLink);
  const [isOpen, setIsOpen] = useState(false);
  const picture = (
    <img
      alt={alt}
      className={`max-w-full rounded-md border object-contain ${className}`}
      height={drawing?.height}
      loading="lazy"
      onError={onError}
      referrerPolicy="no-referrer"
      src={src}
      title={title}
      width={drawing?.width}
    />
  );
  if (inLink) return picture;
  const label = messages.recordView.expandFullscreen;
  return (
    <>
      <button
        aria-label={alt ? `${label}: ${alt}` : label}
        className="my-2 inline-block max-w-full cursor-zoom-in rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={(event) => {
          keepHere(event);
          setIsOpen(true);
        }}
        type="button"
      >
        {picture}
      </button>
      {/* biome-ignore lint/a11y: only stops clicks in the dialog from reaching what is behind it */}
      <span className="contents" onClick={keepHere} onKeyDown={keepHere} role="presentation">
        <Dialog onOpenChange={setIsOpen} open={isOpen}>
          <DialogContent
            aria-describedby={undefined}
            className="flex max-h-[92vh] w-auto max-w-[96vw] flex-col gap-3 p-4 sm:max-w-[96vw]"
          >
            <DialogTitle className="min-h-5 pr-8 font-medium text-sm">
              {alt || messages.recordView.preview}
            </DialogTitle>
            <div className="min-h-0 overflow-auto">
              <img
                alt={alt}
                className={`mx-auto max-w-none rounded-md ${className}`}
                referrerPolicy="no-referrer"
                src={src}
                style={drawing ? largeDrawing(drawing) : { maxHeight: "80vh", maxWidth: "90vw" }}
              />
            </div>
          </DialogContent>
        </Dialog>
      </span>
    </>
  );
}

const watchTheme = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
};

/** Fenced `mermaid` or `svg`, shown as what it draws. `children` is its code, for when it cannot be drawn. */
export function MarkdownDiagram({
  kind,
  source,
  children,
}: {
  kind: MarkdownDrawing;
  source: string;
  children: ReactNode;
}) {
  const messages = useCoreI18n();
  const id = useId();
  const isDarkPage = useSyncExternalStore(watchTheme, isDarkTheme, () => false);
  const isDark = kind === "mermaid" && isDarkPage;
  const [drawn, setDrawn] = useState<SvgPicture | "failed" | null>(null);

  useEffect(() => {
    let isCurrent = true;
    const draw = async () => {
      const svg =
        kind === "svg"
          ? source
          : await drawMermaid(source, {
              id: `diagram-${id.replace(/\W/g, "")}`,
              fontFamily: PICTURE_FONT,
              isDark,
              current: () => isCurrent,
            });
      if (isCurrent) setDrawn((svg && svgPicture(svg)) || "failed");
    };
    draw().catch(() => isCurrent && setDrawn("failed"));
    return () => {
      isCurrent = false;
    };
  }, [kind, source, id, isDark]);

  if (drawn === "failed") return <>{children}</>;
  if (!drawn) {
    return (
      <p className="my-2 rounded-md border bg-muted/40 px-3 py-6 text-center text-muted-foreground text-xs">
        {messages.docEditor.codePreviewLoading}
      </p>
    );
  }
  return (
    <MarkdownPicture
      alt={markdownDrawingTitle(kind, source) ?? ""}
      // Whoever draws a picture sees it on white; Mermaid follows the theme.
      className={`h-auto max-h-[36rem] p-2 ${kind === "svg" ? "bg-white" : ""}`}
      drawing={drawn}
      onError={() => setDrawn("failed")}
      src={drawn.src}
    />
  );
}
