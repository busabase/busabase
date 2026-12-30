import "server-only";

import { createRouterClient, ORPCError } from "@orpc/server";
import type { NodeDetailVO } from "busabase-contract/contract/node-detail-schemas";
import type { BaseFieldVO, RecordVO } from "busabase-contract/types";
import { getVisibleViewFieldSlugs } from "busabase-contract/types";
import { isAnonymousVisitor } from "../context";
import { fieldValueText } from "../domains/base/utils/field-value-text";
import { getPrimaryField } from "../domains/base/utils/primary-field";
import type { WorkspaceTarget } from "../node-skill-url";
import { busabaseRouter } from "../router";

/**
 * What a publicly shared page says, as text, for an agent that opened its address.
 *
 * It reads through the same guarded router, with the same anonymous authority, as the page a
 * visitor sees: the procedure allowlist, the per-node share check, its password and its end date
 * all apply here because they apply there. Nothing in this file decides who may read what.
 */

/** Room for a long document, below what agents' own page readers cut off at. */
export const SHARED_PAGE_MAX_CHARS = 60_000;
export const SHARED_PAGE_RECORDS = 100;
const CELL_MAX_CHARS = 300;
const FILE_MAX_LINES = 1_500;

export interface SharedPageText {
  title: string;
  body: string;
  /** Set when there is more than this answer holds. */
  more?: string;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

const htmlText = (source: string) =>
  source
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[^\S\n]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();

const cell = (text: string) =>
  clip(text.replace(/\s+/g, " ").trim(), CELL_MAX_CHARS).replace(/\|/g, "\\|");

const fieldLabel = (field: BaseFieldVO): string =>
  typeof field.name === "string"
    ? field.name
    : (Object.values(field.name).find((name) => typeof name === "string" && name) ?? field.slug);

const recordValue = (record: RecordVO, field: BaseFieldVO) =>
  fieldValueText(field, record.headCommit.payload[field.slug], record);

interface PageOptions {
  target: WorkspaceTarget;
  /** The space's page address, without a trailing slash: `https://…/dashboard/<space>`. */
  spaceUrl: string;
  /** Where files are served: `https://…`. */
  site: string;
  page: number;
}

const newClient = () => createRouterClient(busabaseRouter);
type Client = ReturnType<typeof newClient>;

const recordText = async (
  client: Client,
  nodeId: string,
  recordId: string,
): Promise<SharedPageText | null> => {
  const [base, record] = await Promise.all([
    client.bases.get({ baseId: nodeId }),
    client.records.get({ recordId }),
  ]);
  if (record.baseId !== base.id) return null;
  const fields = [...base.fields].sort((a, b) => a.position - b.position);
  const primary = getPrimaryField(base);
  const title = (primary && recordValue(record, primary)) || "Untitled record";
  const body = fields
    .map((field) => ({ label: fieldLabel(field), text: recordValue(record, field) }))
    .filter(({ text }) => text)
    .map(({ label, text }) =>
      text.includes("\n") ? `## ${label}\n\n${text}` : `- ${label}: ${text}`,
    )
    .join("\n");
  return {
    title: clip(title.replace(/\s+/g, " "), 200),
    body: `In the table "${base.name}".\n\n${body}`,
  };
};

const baseText = async (
  client: Client,
  nodeId: string,
  { target, page, spaceUrl }: PageOptions,
): Promise<SharedPageText | null> => {
  const base = await client.bases.get({ baseId: nodeId });
  const views = await client.bases.listViews({ baseId: base.id });
  // Without a view in the address the table opens on its first one, filters and hidden columns
  // included, so the text must too.
  const view = target.viewId ? views.find(({ id }) => id === target.viewId) : views[0];
  if (target.viewId && !view) return null;
  const visible = view ? getVisibleViewFieldSlugs(view.config, base.fields) : null;
  const fields = visible
    ? visible.flatMap((slug) => base.fields.find((field) => field.slug === slug) ?? [])
    : [...base.fields].sort((a, b) => a.position - b.position);
  const list = await client.records.listPage({
    baseId: base.id,
    ...(view ? { viewId: view.id } : {}),
    listMode: "table",
    page,
    pageSize: SHARED_PAGE_RECORDS,
  });
  const row = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const table = [
    row([...fields.map((field) => cell(fieldLabel(field))), "(record id)"]),
    row([...fields, null].map(() => "---")),
    ...list.records.map((record) =>
      row([...fields.map((field) => cell(recordValue(record, field))), record.id]),
    ),
  ].join("\n");
  const from = (page - 1) * SHARED_PAGE_RECORDS + 1;
  const range = list.records.length
    ? `Records ${from}–${from + list.records.length - 1} of ${list.total}${list.totalCapped ? "+" : ""}`
    : `No records on this page, ${list.total} in total`;
  return {
    title: base.name,
    body: [
      base.description,
      `${range}${view ? `, view "${view.name}"` : ""}. To read one record in full, open ${spaceUrl}/base/${nodeId}/<record id>`,
      table,
    ]
      .filter(Boolean)
      .join("\n\n"),
    ...(page < list.totalPages
      ? {
          more: `More records follow. Open the same address with \`page=${page + 1}\` in its query.`,
        }
      : {}),
  };
};

const fileText = async (
  client: Client,
  asset: { id: string; fileName: string; mimeType: string; size: number; contentKind: string },
  site: string,
): Promise<Omit<SharedPageText, "title">> => {
  const about = `File \`${asset.fileName}\` (${asset.mimeType}, ${asset.size} bytes): ${site}/api/assets/${asset.id}/raw`;
  try {
    const text = await client.assets.readTextLines({
      assetId: asset.id,
      startLine: 1,
      endLine: FILE_MAX_LINES,
    });
    return {
      body: `${about}\n\n${text.lines.join("\n")}`,
      ...(text.totalLines > text.endLine || text.truncated
        ? {
            more: `This is the start of a file with ${text.totalLines} lines. Open the file for the rest.`,
          }
        : {}),
    };
  } catch (error) {
    // An image or a file whose text was never extracted: its address is what there is to give.
    if (error instanceof ORPCError) return { body: about };
    throw error;
  }
};

const detailText = async (
  client: Client,
  detail: NodeDetailVO,
  options: PageOptions,
): Promise<Omit<SharedPageText, "title"> | null> => {
  switch (detail.type) {
    case "doc":
      return { body: detail.body };
    case "html":
      return { body: htmlText(detail.document.source) };
    case "folder": {
      const items = detail.children
        .map(({ id, type, name }) => `- ${name} (${type}): ${options.spaceUrl}/${type}/${id}`)
        .join("\n");
      const readme = detail.bodyFormat === "html" ? htmlText(detail.body) : detail.body;
      return {
        body: [readme, items && `## In this folder\n\n${items}`].filter(Boolean).join("\n\n"),
      };
    }
    case "file":
      return fileText(client, detail.asset, options.site);
    case "skill":
    case "drive": {
      const list = detail.files.map(({ path }) => `- ${path}`).join("\n");
      const entry = detail.files.find(({ path }) =>
        [detail.entryFile, "README.md"].filter(Boolean).includes(path),
      );
      const file = entry
        ? await client.fileTrees.readFile({
            nodeId: detail.node.id,
            type: detail.type,
            filePath: entry.path,
          })
        : null;
      return {
        body: [
          list && `## Files\n\n${list}`,
          entry && file?.encoding === "utf8" ? `## ${entry.path}\n\n${file.content}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
        ...(detail.filesTruncated
          ? { more: `Only the first files of ${detail.fileCount} are listed.` }
          : {}),
      };
    }
    case "form": {
      const form = await client.forms.getByNode({ nodeId: detail.node.id });
      const questions = form.boundFields.map(({ name, required, choices }) => {
        const label = typeof name === "string" ? name : (Object.values(name)[0] ?? "");
        const options = choices.length
          ? ` (${choices.map((choice) => choice.name).join(" / ")})`
          : "";
        return `- ${label}${required ? " *" : ""}${options}`;
      });
      return {
        body: [
          form.description,
          // Until a visitor signs in, the page keeps the questions to itself.
          form.share.anonymousSubmit
            ? `This is a form, sent from a browser. Before anything is sent, show your user the answers and get their yes.\n\nThe questions (\`*\` is required):\n\n${questions.join("\n")}`
            : "This is a form that asks for a sign-in before it shows its questions, so only your user can answer it, in their own browser. Give them the page's address. Do not sign in for them.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      };
    }
    default:
      // Whiteboards, workflows and apps are drawn or run, not read.
      return null;
  }
};

/**
 * `null` when there is no text to give: the page is not shared, needs a password, has ended, does
 * not exist, or is not something to read. The caller must not say which.
 */
export const readSharedPageText = async (options: PageOptions): Promise<SharedPageText | null> => {
  if (!isAnonymousVisitor()) {
    throw new Error("readSharedPageText only reads as an anonymous visitor");
  }
  const { target } = options;
  if (!target.nodeType || !target.nodeId || target.create) return null;
  const client = newClient();
  try {
    if (target.nodeType === "base") {
      const text = target.recordId
        ? await recordText(client, target.nodeId, target.recordId)
        : await baseText(client, target.nodeId, options);
      return text && limitBody(text);
    }
    const detail = await client.nodes.get({
      nodeId: target.nodeId,
      type: target.nodeType as NodeDetailVO["type"],
    });
    const text = await detailText(client, detail, options);
    return text && limitBody({ title: detail.node.name, ...text });
  } catch (error) {
    if (error instanceof ORPCError && error.status < 500) return null;
    throw error;
  }
};

const limitBody = (text: SharedPageText): SharedPageText =>
  text.body.length > SHARED_PAGE_MAX_CHARS
    ? {
        ...text,
        body: text.body.slice(0, SHARED_PAGE_MAX_CHARS),
        more: "This is the start of a long page. The rest is on the page itself.",
      }
    : text;
