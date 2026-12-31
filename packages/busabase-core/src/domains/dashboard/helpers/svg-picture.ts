/** Fonts of the page are not there in a picture, so its words use one of the system. */
export const PICTURE_FONT = "ui-sans-serif, system-ui, sans-serif";

export interface SvgPicture {
  src: string;
  width: number;
  height: number;
}

const sizeOf = (svg: Element): { width: number; height: number } | null => {
  const box = svg
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const length = (name: string) => {
    const value = /^\s*(\d*\.?\d+)(?:px)?\s*$/.exec(svg.getAttribute(name) ?? "")?.[1];
    return value === undefined ? undefined : Number(value);
  };
  const width = length("width") ?? box?.[2];
  const height = length("height") ?? box?.[3];
  return width && height && width > 0 && height > 0 ? { width, height } : null;
};

/**
 * SVG source as the address of a picture, or null when it is none.
 *
 * Shown in an `<img>`, where a browser runs no script and loads nothing from
 * outside, whatever the source says: it was written by somebody else. The HTML
 * parser reads it because agents leave out `xmlns` or write `&nbsp;` and `<br>`,
 * which a picture would refuse.
 */
export const svgPicture = (source: string): SvgPicture | null => {
  const svg = new DOMParser().parseFromString(source, "text/html").querySelector("svg");
  const size = svg && sizeOf(svg);
  if (!svg || !size) return null;
  if (!svg.hasAttribute("viewBox")) svg.setAttribute("viewBox", `0 0 ${size.width} ${size.height}`);
  svg.setAttribute("width", String(size.width));
  svg.setAttribute("height", String(size.height));
  svg.style.removeProperty("max-width");
  if (!svg.hasAttribute("font-family")) svg.setAttribute("font-family", PICTURE_FONT);
  const xml = new XMLSerializer().serializeToString(svg);
  return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`, ...size };
};
