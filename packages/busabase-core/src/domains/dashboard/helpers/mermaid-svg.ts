let drawing = Promise.resolve();

export const isDarkTheme = () => document.documentElement.classList.contains("dark");

/**
 * Draws a Mermaid diagram as SVG source.
 *
 * Mermaid has a shared configuration singleton. Keep initialize + render
 * together, also across a Doc and a task that are open at once, so one diagram
 * cannot change another's theme. Null when `current` says nobody waits for it.
 */
export const drawMermaid = async (
  source: string,
  {
    id,
    fontFamily,
    isDark,
    current,
  }: { id: string; fontFamily: string; isDark: boolean; current: () => boolean },
): Promise<string | null> => {
  const previous = drawing;
  let release = () => {};
  drawing = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  let staging: HTMLDivElement | undefined;
  try {
    if (!current()) return null;
    const { default: mermaid } = await import("mermaid");
    if (!current()) return null;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: isDark ? "dark" : "default",
      fontFamily,
      htmlLabels: false,
    });
    // Mermaid measures text in a live DOM. Own that temporary container so an
    // invalid diagram cannot leave an error SVG attached to document.body.
    staging = document.createElement("div");
    staging.className = "doc-mermaid-staging";
    staging.style.cssText =
      "position:absolute;visibility:hidden;pointer-events:none;inset-inline-start:0";
    document.body.append(staging);
    const { svg } = await mermaid.render(id, source, staging);
    return svg;
  } finally {
    staging?.remove();
    release();
  }
};
