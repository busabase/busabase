const DEVICE_VIEWPORT = '<meta name="viewport" content="width=device-width,initial-scale=1">';

/**
 * A page without its own viewport tag lays out at desktop width in a phone
 * WebView and shrinks to fit, so its text becomes unreadably small. Give it the
 * frame's width instead, as the web's iframe does. A page that sets its own
 * viewport is left alone.
 */
export const withDeviceViewport = (page: string): string => {
  if (/<meta[^>]+name\s*=\s*["']?viewport/i.test(page)) return page;
  if (/<head[\s>]/i.test(page)) {
    return page.replace(/<head[^>]*>/i, (tag) => `${tag}${DEVICE_VIEWPORT}`);
  }
  return page.replace(/^(\s*<!doctype[^>]*>)?/i, (doctype) => `${doctype}${DEVICE_VIEWPORT}`);
};
