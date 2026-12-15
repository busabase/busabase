/**
 * The "which node / which place" sentence every Agent prompt opens with, per locale.
 *
 * Split out of `node-agent-prompts.ts` so that the copy-locator entry points (the dashboard
 * shell, the New-item modal) can render this one line without pulling in the full prompt
 * catalogue — every scenario in every locale, ~200 KB of source — which only the prompts
 * dialog needs and now loads on demand.
 */

import { getNodeType } from "busabase-contract/domains";
import type { CoreLocale } from "../../../i18n";
import type {
  CreateNodePromptContext,
  NodePromptContext,
  NodePromptScope,
} from "./node-agent-prompts";

/** Per-locale sentence naming the target node, plus the space when we know it. */
export const TARGET_LINE: Record<CoreLocale, (c: NodePromptContext, typeLabel: string) => string> =
  {
    en: (c, typeLabel) =>
      `Target: the Busabase ${typeLabel} "${c.nodeName}" (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, in space "${c.spaceName ?? c.spaceId}" (spaceId: ${c.spaceId})` : "") +
      ".",
    "zh-CN": (c, typeLabel) =>
      `目标：Busabase 的 ${typeLabel}「${c.nodeName}」（nodeId: ${c.nodeId}）` +
      (c.spaceId ? `，位于空间「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）` : "") +
      "。",
    "zh-TW": (c, typeLabel) =>
      `目標：Busabase 的 ${typeLabel}「${c.nodeName}」（nodeId: ${c.nodeId}）` +
      (c.spaceId ? `，位於空間「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）` : "") +
      "。",
    ja: (c, typeLabel) =>
      `対象：Busabase の ${typeLabel}「${c.nodeName}」（nodeId: ${c.nodeId}）` +
      (c.spaceId ? `、スペース「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）内` : "") +
      "。",
    ko: (c, typeLabel) =>
      `대상: Busabase ${typeLabel} "${c.nodeName}" (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, 스페이스 "${c.spaceName ?? c.spaceId}" (spaceId: ${c.spaceId}) 소속` : "") +
      ".",
    es: (c, typeLabel) =>
      `Destino: ${typeLabel} de Busabase «${c.nodeName}» (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, en el espacio «${c.spaceName ?? c.spaceId}» (spaceId: ${c.spaceId})` : "") +
      ".",
    pt: (c, typeLabel) =>
      `Alvo: ${typeLabel} do Busabase “${c.nodeName}” (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, no espaço “${c.spaceName ?? c.spaceId}” (spaceId: ${c.spaceId})` : "") +
      ".",
    vi: (c, typeLabel) =>
      `Đối tượng: ${typeLabel} “${c.nodeName}” của Busabase (nodeId: ${c.nodeId})` +
      (c.spaceId
        ? `, trong không gian “${c.spaceName ?? c.spaceId}” (spaceId: ${c.spaceId})`
        : "") +
      ".",
    fr: (c, typeLabel) =>
      `Cible : ${typeLabel} Busabase « ${c.nodeName} » (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, dans l'espace « ${c.spaceName ?? c.spaceId} » (spaceId: ${c.spaceId})` : "") +
      ".",
    de: (c, typeLabel) =>
      `Ziel: ${typeLabel} „${c.nodeName}“ in Busabase (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, im Space „${c.spaceName ?? c.spaceId}“ (spaceId: ${c.spaceId})` : "") +
      ".",
  };

type ScopeOf<K extends NodePromptScope["kind"]> = Extract<NodePromptScope, { kind: K }>;

/**
 * Appended to the target line when the prompt is about one column, one record or
 * one cell rather than the whole node. Kept as a separate sentence (instead of
 * folded into `TARGET_LINE`) so both halves stay readable and the node-level
 * wording is byte-identical to what it has always been.
 *
 * Every one of these is phrased as a FENCE ("leave every other … alone"), not
 * just a pointer. Naming the target tells the agent where to start; the fence is
 * what stops a "clean up this value" from turning into a sweep of the column.
 */

/** One builder per narrowing scope. `node` adds nothing, so it has no entry. */
interface ScopeLineBuilders {
  field: (scope: ScopeOf<"field">) => string;
  record: (scope: ScopeOf<"record">) => string;
  cell: (scope: ScopeOf<"cell">) => string;
}

const SCOPE_LINES: Record<CoreLocale, ScopeLineBuilders> = {
  en: {
    field: (s) =>
      ` Work on ONE field only: "${s.fieldName}" (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, type: ${s.fieldType}` : ""
      }). Leave every other field alone.`,
    record: (s) =>
      ` Work on ONE record only: ${s.recordTitle ? `"${s.recordTitle}" ` : ""}(recordId: ${
        s.recordId
      }). Leave every other record alone.`,
    cell: (s) =>
      ` Work on ONE value only: the "${s.fieldName}" field (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, type: ${s.fieldType}` : ""
      }) of the record ${s.recordTitle ? `"${s.recordTitle}" ` : ""}(recordId: ${
        s.recordId
      }). Do not touch any other field of this record, and do not touch this field on any other record.`,
  },
  "zh-CN": {
    field: (s) =>
      ` 只处理其中一个字段：「${s.fieldName}」（fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `，类型：${s.fieldType}` : ""
      }），其他字段一律不要动。`,
    record: (s) =>
      ` 只处理其中一条记录：${s.recordTitle ? `「${s.recordTitle}」` : ""}（recordId: ${
        s.recordId
      }），其他记录一律不要动。`,
    cell: (s) =>
      ` 只处理其中一个值：记录 ${s.recordTitle ? `「${s.recordTitle}」` : ""}（recordId: ${
        s.recordId
      }）的「${s.fieldName}」字段（fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `，类型：${s.fieldType}` : ""
      }）。这条记录的其他字段不要动，其他记录的这个字段也不要动。`,
  },
  "zh-TW": {
    field: (s) =>
      ` 只處理其中一個欄位：「${s.fieldName}」（fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `，型別：${s.fieldType}` : ""
      }），其他欄位一律不要動。`,
    record: (s) =>
      ` 只處理其中一筆記錄：${s.recordTitle ? `「${s.recordTitle}」` : ""}（recordId: ${
        s.recordId
      }），其他記錄一律不要動。`,
    cell: (s) =>
      ` 只處理其中一個值：記錄 ${s.recordTitle ? `「${s.recordTitle}」` : ""}（recordId: ${
        s.recordId
      }）的「${s.fieldName}」欄位（fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `，型別：${s.fieldType}` : ""
      }）。這筆記錄的其他欄位不要動，其他記錄的這個欄位也不要動。`,
  },
  ja: {
    field: (s) =>
      ` 対象はフィールド 1 つだけです：「${s.fieldName}」（fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `、型：${s.fieldType}` : ""
      }）。他のフィールドには触れないでください。`,
    record: (s) =>
      ` 対象はレコード 1 件だけです：${s.recordTitle ? `「${s.recordTitle}」` : ""}（recordId: ${
        s.recordId
      }）。他のレコードには触れないでください。`,
    cell: (s) =>
      ` 対象は値 1 つだけです：レコード ${s.recordTitle ? `「${s.recordTitle}」` : ""}（recordId: ${
        s.recordId
      }）の「${s.fieldName}」フィールド（fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `、型：${s.fieldType}` : ""
      }）。このレコードの他のフィールドにも、他のレコードのこのフィールドにも触れないでください。`,
  },
  ko: {
    field: (s) =>
      ` 필드 하나만 다뤄 주세요: "${s.fieldName}" (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, 유형: ${s.fieldType}` : ""
      }). 다른 필드는 건드리지 마세요.`,
    record: (s) =>
      ` 레코드 하나만 다뤄 주세요: ${s.recordTitle ? `"${s.recordTitle}" ` : ""}(recordId: ${
        s.recordId
      }). 다른 레코드는 건드리지 마세요.`,
    cell: (s) =>
      ` 값 하나만 다뤄 주세요: 레코드 ${s.recordTitle ? `"${s.recordTitle}" ` : ""}(recordId: ${
        s.recordId
      })의 "${s.fieldName}" 필드 (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, 유형: ${s.fieldType}` : ""
      }). 이 레코드의 다른 필드도, 다른 레코드의 이 필드도 건드리지 마세요.`,
  },
  es: {
    field: (s) =>
      ` Trabaja con UN solo campo: «${s.fieldName}» (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, tipo: ${s.fieldType}` : ""
      }). No toques ningún otro campo.`,
    record: (s) =>
      ` Trabaja con UN solo registro: ${s.recordTitle ? `«${s.recordTitle}» ` : ""}(recordId: ${
        s.recordId
      }). No toques ningún otro registro.`,
    cell: (s) =>
      ` Trabaja con UN solo valor: el campo «${s.fieldName}» (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, tipo: ${s.fieldType}` : ""
      }) del registro ${s.recordTitle ? `«${s.recordTitle}» ` : ""}(recordId: ${
        s.recordId
      }). No toques ningún otro campo de este registro ni este campo en ningún otro registro.`,
  },
  pt: {
    field: (s) =>
      ` Trabalhe em UM único campo: “${s.fieldName}” (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, tipo: ${s.fieldType}` : ""
      }). Não mexa em nenhum outro campo.`,
    record: (s) =>
      ` Trabalhe em UM único registro: ${s.recordTitle ? `“${s.recordTitle}” ` : ""}(recordId: ${
        s.recordId
      }). Não mexa em nenhum outro registro.`,
    cell: (s) =>
      ` Trabalhe em UM único valor: o campo “${s.fieldName}” (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, tipo: ${s.fieldType}` : ""
      }) do registro ${s.recordTitle ? `“${s.recordTitle}” ` : ""}(recordId: ${
        s.recordId
      }). Não mexa em nenhum outro campo deste registro nem neste campo em nenhum outro registro.`,
  },
  vi: {
    field: (s) =>
      ` Chỉ làm việc với MỘT trường: “${s.fieldName}” (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, kiểu: ${s.fieldType}` : ""
      }). Đừng động vào bất kỳ trường nào khác.`,
    record: (s) =>
      ` Chỉ làm việc với MỘT bản ghi: ${s.recordTitle ? `“${s.recordTitle}” ` : ""}(recordId: ${
        s.recordId
      }). Đừng động vào bất kỳ bản ghi nào khác.`,
    cell: (s) =>
      ` Chỉ làm việc với MỘT giá trị: trường “${s.fieldName}” (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, kiểu: ${s.fieldType}` : ""
      }) của bản ghi ${s.recordTitle ? `“${s.recordTitle}” ` : ""}(recordId: ${
        s.recordId
      }). Đừng động vào trường khác của bản ghi này, và cũng đừng động vào trường này ở bất kỳ bản ghi nào khác.`,
  },
  fr: {
    field: (s) =>
      ` Travaillez sur UN seul champ : « ${s.fieldName} » (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, type : ${s.fieldType}` : ""
      }). Ne touchez à aucun autre champ.`,
    record: (s) =>
      ` Travaillez sur UN seul enregistrement : ${s.recordTitle ? `« ${s.recordTitle} » ` : ""}(recordId: ${
        s.recordId
      }). Ne touchez à aucun autre enregistrement.`,
    cell: (s) =>
      ` Travaillez sur UNE seule valeur : le champ « ${s.fieldName} » (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, type : ${s.fieldType}` : ""
      }) de l'enregistrement ${s.recordTitle ? `« ${s.recordTitle} » ` : ""}(recordId: ${
        s.recordId
      }). Ne touchez à aucun autre champ de cet enregistrement, ni à ce champ dans un autre enregistrement.`,
  },
  de: {
    field: (s) =>
      ` Arbeiten Sie nur an EINEM Feld: „${s.fieldName}“ (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, Typ: ${s.fieldType}` : ""
      }). Lassen Sie alle anderen Felder unangetastet.`,
    record: (s) =>
      ` Arbeiten Sie nur an EINEM Datensatz: ${s.recordTitle ? `„${s.recordTitle}“ ` : ""}(recordId: ${
        s.recordId
      }). Lassen Sie alle anderen Datensätze unangetastet.`,
    cell: (s) =>
      ` Arbeiten Sie nur an EINEM Wert: dem Feld „${s.fieldName}“ (fieldSlug: ${s.fieldSlug}${
        s.fieldType ? `, Typ: ${s.fieldType}` : ""
      }) des Datensatzes ${s.recordTitle ? `„${s.recordTitle}“ ` : ""}(recordId: ${
        s.recordId
      }). Fassen Sie kein anderes Feld dieses Datensatzes an und dieses Feld in keinem anderen Datensatz.`,
  },
};

export const scopeLine = (locale: CoreLocale, scope: NodePromptScope): string => {
  const builders = SCOPE_LINES[locale];
  switch (scope.kind) {
    case "field":
      return builders.field(scope);
    case "record":
      return builders.record(scope);
    case "cell":
      return builders.cell(scope);
    default:
      return "";
  }
};

/**
 * The "where to work" sentence for one node, narrowed to a field, record or
 * cell when `context.scope` says so — the same target line every prompt for
 * that scope opens with. The locator prompt (`agent-locator.ts`) is this line
 * plus the connection check.
 */
export const renderNodeLocatorTarget = (context: NodePromptContext, locale: CoreLocale): string =>
  renderNodeTargetLine(context, locale) + scopeLine(locale, context.scope ?? { kind: "node" });

/**
 * Just the "which node am I talking about" sentence, without a prompt around it.
 *
 * Exported for the side panel's context chip: when someone types their own
 * message to an agent with a node open, the chip sends this same line. Sharing
 * it with the prompts (rather than writing a second, similar sentence in the
 * agents domain) is what keeps an agent from having to recognise two different
 * phrasings of the same fact.
 */
export const renderNodeTargetLine = (context: NodePromptContext, locale: CoreLocale): string => {
  const definition = getNodeType(context.nodeType);
  return TARGET_LINE[locale](context, definition?.label ?? context.nodeType);
};

export const CREATE_TARGET_LINE: Record<CoreLocale, (c: CreateNodePromptContext) => string> = {
  en: (c) => {
    const where = c.parentNodeId
      ? `inside the folder "${c.parentName ?? c.parentNodeId}" (nodeId: ${c.parentNodeId})`
      : "at the root";
    const space = c.spaceId
      ? ` of the space "${c.spaceName ?? c.spaceId}" (spaceId: ${c.spaceId})`
      : "";
    return `Target: create something new in Busabase, ${where}${space}.`;
  },
  "zh-CN": (c) => {
    const where = c.parentNodeId
      ? `文件夹「${c.parentName ?? c.parentNodeId}」（nodeId: ${c.parentNodeId}）里`
      : "根目录下";
    const space = c.spaceId ? `空间「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）的` : "";
    return `目标：在 Busabase ${space}${where}新建内容。`;
  },
  "zh-TW": (c) => {
    const where = c.parentNodeId
      ? `資料夾「${c.parentName ?? c.parentNodeId}」（nodeId: ${c.parentNodeId}）裡`
      : "根目錄下";
    const space = c.spaceId ? `空間「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）的` : "";
    return `目標：在 Busabase ${space}${where}新建內容。`;
  },
  ja: (c) => {
    const where = c.parentNodeId
      ? `フォルダ「${c.parentName ?? c.parentNodeId}」（nodeId: ${c.parentNodeId}）の中`
      : "ルート直下";
    const space = c.spaceId
      ? `スペース「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）の`
      : "";
    return `対象：Busabase の${space}${where}に新しく作成します。`;
  },
  ko: (c) => {
    const where = c.parentNodeId
      ? `폴더 "${c.parentName ?? c.parentNodeId}" (nodeId: ${c.parentNodeId}) 안`
      : "루트";
    const space = c.spaceId
      ? `스페이스 "${c.spaceName ?? c.spaceId}" (spaceId: ${c.spaceId})의 `
      : "";
    return `대상: Busabase ${space}${where}에 새로 만듭니다.`;
  },
  es: (c) => {
    const where = c.parentNodeId
      ? `dentro de la carpeta «${c.parentName ?? c.parentNodeId}» (nodeId: ${c.parentNodeId})`
      : "en la raíz";
    const space = c.spaceId
      ? ` del espacio «${c.spaceName ?? c.spaceId}» (spaceId: ${c.spaceId})`
      : "";
    return `Destino: crear algo nuevo en Busabase, ${where}${space}.`;
  },
  pt: (c) => {
    const where = c.parentNodeId
      ? `dentro da pasta “${c.parentName ?? c.parentNodeId}” (nodeId: ${c.parentNodeId})`
      : "na raiz";
    const space = c.spaceId
      ? ` do espaço “${c.spaceName ?? c.spaceId}” (spaceId: ${c.spaceId})`
      : "";
    return `Alvo: criar algo novo no Busabase, ${where}${space}.`;
  },
  vi: (c) => {
    const where = c.parentNodeId
      ? `bên trong thư mục “${c.parentName ?? c.parentNodeId}” (nodeId: ${c.parentNodeId})`
      : "ở thư mục gốc";
    const space = c.spaceId
      ? ` của không gian “${c.spaceName ?? c.spaceId}” (spaceId: ${c.spaceId})`
      : "";
    return `Đối tượng: tạo một mục mới trong Busabase, ${where}${space}.`;
  },
  fr: (c) => {
    const where = c.parentNodeId
      ? `dans le dossier « ${c.parentName ?? c.parentNodeId} » (nodeId: ${c.parentNodeId})`
      : "à la racine";
    const space = c.spaceId
      ? ` de l'espace « ${c.spaceName ?? c.spaceId} » (spaceId: ${c.spaceId})`
      : "";
    return `Cible : créer un nouvel élément dans Busabase, ${where}${space}.`;
  },
  de: (c) => {
    const where = c.parentNodeId
      ? `im Ordner „${c.parentName ?? c.parentNodeId}“ (nodeId: ${c.parentNodeId})`
      : "im Stammverzeichnis";
    const space = c.spaceId
      ? ` des Space „${c.spaceName ?? c.spaceId}“ (spaceId: ${c.spaceId})`
      : "";
    return `Ziel: etwas Neues in Busabase erstellen, ${where}${space}.`;
  },
};

/** The "create under folder X" target line — the create flow's locator. */
export const renderCreateTargetLine = (
  context: CreateNodePromptContext,
  locale: CoreLocale,
): string => CREATE_TARGET_LINE[locale](context);
