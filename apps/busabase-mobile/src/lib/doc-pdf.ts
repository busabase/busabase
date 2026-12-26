import { File, Paths } from "expo-file-system";
import * as Print from "expo-print";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";
import { buildDocPrintHtml, pdfFileName } from "./doc-print-html";

/**
 * A4 in points. Without a size the system prints US Letter, whatever `@page`
 * says. Android takes the margins from `@page`; iOS only takes them from here.
 */
const A4_PAGE = {
  width: 595,
  height: 842,
  margins: { top: 45, bottom: 45, left: 40, right: 40 },
};

/** A browser prints the page itself: open its print dialog on a copy of the Doc only. */
const printInBrowser = (html: string) =>
  new Promise<void>((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = "position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0";
    frame.onload = () => {
      const view = frame.contentWindow;
      if (!view) {
        frame.remove();
        reject(new Error("Printing is not available"));
        return;
      }
      view.addEventListener("afterprint", () => frame.remove(), { once: true });
      view.focus();
      view.print();
      resolve();
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });

/**
 * Turn a Doc into a PDF and hand it to the system share sheet, where it can be
 * saved to Files or sent on. The file carries the Doc's name, because that is
 * what the person receiving it sees.
 */
export async function exportDocToPdf(doc: {
  title: string;
  body: string;
  serverUrl: string | null;
}): Promise<void> {
  const html = buildDocPrintHtml(doc);
  if (Platform.OS === "web") {
    await printInBrowser(html);
    return;
  }
  const printed = new File((await Print.printToFileAsync({ html, ...A4_PAGE })).uri);
  const named = new File(Paths.cache, pdfFileName(doc.title));
  if (named.exists) named.delete();
  printed.move(named);
  await Sharing.shareAsync(named.uri, {
    mimeType: "application/pdf",
    UTI: "com.adobe.pdf",
    dialogTitle: doc.title,
  });
}
