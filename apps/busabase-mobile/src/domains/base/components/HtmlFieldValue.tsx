import {
  HTML_DOCUMENT_SANDBOX,
  isFullHtmlDocument,
  sanitizeHtml,
} from "busabase-core/dashboard/html";
import { useMemo, useState } from "react";
import { Linking, Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { withDeviceViewport } from "~/domains/base/utils/html-viewport";
import { useI18n } from "~/i18n";
import { radius, typography } from "~/theme/tokens";
import { useTokens } from "~/theme/use-tokens";

const COLLAPSED_HEIGHT = 220;
const MIN_FRAGMENT_HEIGHT = 24;

// Reports the fragment's rendered height to React Native so the frame fits it.
const MEASURE_SCRIPT = `(function(){function post(){window.ReactNativeWebView.postMessage(String(document.documentElement.scrollHeight));}
window.addEventListener("load",post);new ResizeObserver(post).observe(document.body);post();})();true;`;

const fragmentDocument = (body: string, colors: { text: string; link: string }) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank"><style>html,body{margin:0;padding:0;background:transparent;}body{font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",sans-serif;color:${colors.text};overflow-wrap:anywhere;}a{color:${colors.link};}img{max-width:100%;height:auto;}table{border-collapse:collapse;max-width:100%;}td,th{border:1px solid #ddd;padding:4px 6px;}p:first-child,h1:first-child,h2:first-child,h3:first-child{margin-top:0;}p:last-child{margin-bottom:0;}</style></head><body>${body}</body></html>`;

/** Open links the page asks to follow in the phone's browser, never inside the frame. */
const openOutside = (url: string) => {
  if (/^(https?:|mailto:|tel:)/i.test(url)) void Linking.openURL(url).catch(() => undefined);
};

/**
 * An `html` field on the record screen, read the way the web shows it:
 * - a whole page (`<!doctype html>` / `<html>`) renders in a frame where nothing
 *   runs (no scripts, opaque origin — the web's `HTML_DOCUMENT_SANDBOX`);
 * - a rich-text fragment goes through the web's tag/href allowlist
 *   (`sanitizeHtml`) and renders at its own height, collapsed when long.
 */
export function HtmlFieldValue({ html }: { html: string }) {
  const tokens = useTokens();
  const { t } = useI18n();
  const { height: windowHeight } = useWindowDimensions();
  const [showSource, setShowSource] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [contentHeight, setContentHeight] = useState(MIN_FRAGMENT_HEIGHT);
  const isDocument = isFullHtmlDocument(html);
  const fragment = useMemo(
    () =>
      isDocument
        ? ""
        : fragmentDocument(sanitizeHtml(html), {
            text: tokens.foreground,
            link: tokens.primary,
          }),
    [html, isDocument, tokens.foreground, tokens.primary],
  );

  const documentHeight = Math.min(windowHeight * 0.7, 640);
  const collapsible = !isDocument && contentHeight > COLLAPSED_HEIGHT + 40;
  const frameHeight = isDocument
    ? documentHeight
    : collapsible && !expanded
      ? COLLAPSED_HEIGHT
      : Math.max(contentHeight, MIN_FRAGMENT_HEIGHT);

  const onMessage = (event: WebViewMessageEvent) => {
    const next = Number(event.nativeEvent.data);
    if (Number.isFinite(next) && next > 0) setContentHeight(Math.ceil(next));
  };

  const frame =
    Platform.OS === "web" ? (
      <iframe
        data-testid="html-field-frame"
        referrerPolicy="no-referrer"
        // A page runs nothing; a sanitized fragment also runs nothing but stays
        // same-origin so its height can be read after it loads.
        sandbox={
          isDocument
            ? HTML_DOCUMENT_SANDBOX
            : "allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        }
        srcDoc={isDocument ? html : fragment}
        onLoad={(event) => {
          if (isDocument) return;
          const doc = event.currentTarget.contentDocument;
          if (doc) setContentHeight(doc.documentElement.scrollHeight);
        }}
        style={{ border: 0, display: "block", height: frameHeight, width: "100%" }}
        title={t.recordView.htmlPreview}
      />
    ) : (
      <WebView
        // Same whitelist as the HTML node screen; navigation is decided below.
        originWhitelist={["*"]}
        source={{ html: isDocument ? withDeviceViewport(html) : fragment }}
        // Scripts stay off for a page; a sanitized fragment has none of its own,
        // and only our height probe runs in it.
        javaScriptEnabled={!isDocument}
        injectedJavaScript={isDocument ? undefined : MEASURE_SCRIPT}
        onMessage={isDocument ? undefined : onMessage}
        onShouldStartLoadWithRequest={(request) => {
          // The field's own document loads as about:blank (iOS) or a data: URL (Android).
          if (/^(about|data):/i.test(request.url)) return true;
          openOutside(request.url);
          return false;
        }}
        scrollEnabled={isDocument}
        style={{ backgroundColor: "transparent", height: frameHeight }}
      />
    );

  return (
    <View style={styles.wrap}>
      {showSource ? (
        <View style={[styles.source, { backgroundColor: tokens.muted }]}>
          <Text selectable style={[styles.sourceText, { color: tokens.foreground }]}>
            {html}
          </Text>
        </View>
      ) : (
        <View
          style={[
            isDocument ? styles.documentFrame : null,
            isDocument ? { borderColor: tokens.border } : null,
          ]}
        >
          {frame}
        </View>
      )}
      <View style={styles.actions}>
        {collapsible && !showSource ? (
          <Text
            accessibilityRole="button"
            onPress={() => setExpanded((current) => !current)}
            style={[typography.small, { color: tokens.primary }]}
          >
            {expanded ? t.recordView.showLess : t.recordView.showMore}
          </Text>
        ) : null}
        <Text
          accessibilityRole="button"
          onPress={() => setShowSource((current) => !current)}
          style={[typography.small, { color: tokens.mutedForeground }]}
        >
          {showSource ? t.recordView.htmlPreview : t.recordView.htmlSource}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  documentFrame: {
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  actions: { flexDirection: "row", gap: 16 },
  source: { borderRadius: radius.md, padding: 10 },
  sourceText: { fontFamily: Platform.select({ ios: "Menlo", default: "monospace" }), fontSize: 12 },
});
