/**
 * The "which node / which place" sentence every Agent prompt opens with, per locale.
 *
 * Split out of `node-agent-prompts.ts` so that the copy-locator entry points (the dashboard
 * shell, the New-item modal) can render this one line without pulling in the full prompt
 * catalogue — every scenario in every locale, ~200 KB of source — which only the prompts
 * dialog needs and now loads on demand.
 */

import { getNodeType } from "busabase-contract/domains";
import { AGENT_BRAND } from "../../../agent-brand";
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
      `Target: the ${AGENT_BRAND.displayName} ${typeLabel} "${c.nodeName}" (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, in space "${c.spaceName ?? c.spaceId}" (spaceId: ${c.spaceId})` : "") +
      ".",
    "zh-CN": (c, typeLabel) =>
      `目标：${AGENT_BRAND.displayName} 的 ${typeLabel}「${c.nodeName}」（nodeId: ${c.nodeId}）` +
      (c.spaceId ? `，位于空间「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）` : "") +
      "。",
    "zh-TW": (c, typeLabel) =>
      `目標：${AGENT_BRAND.displayName} 的 ${typeLabel}「${c.nodeName}」（nodeId: ${c.nodeId}）` +
      (c.spaceId ? `，位於空間「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）` : "") +
      "。",
    ja: (c, typeLabel) =>
      `対象：${AGENT_BRAND.displayName} の ${typeLabel}「${c.nodeName}」（nodeId: ${c.nodeId}）` +
      (c.spaceId ? `、スペース「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）内` : "") +
      "。",
    ko: (c, typeLabel) =>
      `대상: ${AGENT_BRAND.displayName} ${typeLabel} "${c.nodeName}" (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, 스페이스 "${c.spaceName ?? c.spaceId}" (spaceId: ${c.spaceId}) 소속` : "") +
      ".",
    es: (c, typeLabel) =>
      `Destino: ${typeLabel} de ${AGENT_BRAND.displayName} «${c.nodeName}» (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, en el espacio «${c.spaceName ?? c.spaceId}» (spaceId: ${c.spaceId})` : "") +
      ".",
    pt: (c, typeLabel) =>
      `Alvo: ${typeLabel} do ${AGENT_BRAND.displayName} “${c.nodeName}” (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, no espaço “${c.spaceName ?? c.spaceId}” (spaceId: ${c.spaceId})` : "") +
      ".",
    vi: (c, typeLabel) =>
      `Đối tượng: ${typeLabel} “${c.nodeName}” của ${AGENT_BRAND.displayName} (nodeId: ${c.nodeId})` +
      (c.spaceId
        ? `, trong không gian “${c.spaceName ?? c.spaceId}” (spaceId: ${c.spaceId})`
        : "") +
      ".",
    fr: (c, typeLabel) =>
      `Cible : ${typeLabel} ${AGENT_BRAND.displayName} « ${c.nodeName} » (nodeId: ${c.nodeId})` +
      (c.spaceId ? `, dans l'espace « ${c.spaceName ?? c.spaceId} » (spaceId: ${c.spaceId})` : "") +
      ".",
    de: (c, typeLabel) =>
      `Ziel: ${typeLabel} „${c.nodeName}“ in ${AGENT_BRAND.displayName} (nodeId: ${c.nodeId})` +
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

/**
 * A `skill` cell gets its own sentence instead of the "ONE value only" fence: the
 * files in it are instructions to follow, and following them may well mean
 * updating the rest of the record. What stays fenced is the skill itself.
 */
const SKILL_CELL_LINES: Record<CoreLocale, (scope: ScopeOf<"cell">) => string> = {
  en: (s) =>
    ` The skill to use is the folder of files stored in the "${s.fieldName}" field (fieldSlug: ${s.fieldSlug}, type: skill) of the record ${s.recordTitle ? `"${s.recordTitle}" ` : ""}(recordId: ${s.recordId}). It belongs to this one record, so read the record first: each file in that field has a \`path\` and an \`assetId\` (read its text with \`assets_read_text_lines\`, or \`${AGENT_BRAND.cliPackage} assets read-lines\`), and the record's other fields are the background for the job. To change the skill, upload the new file and update only this field, keeping every other file's entry and \`path\` as they are. Never change this field on another record.`,
  "zh-CN": (s) =>
    ` 要用的技能，是记录 ${s.recordTitle ? `「${s.recordTitle}」` : ""}（recordId: ${s.recordId}）的「${s.fieldName}」字段（fieldSlug: ${s.fieldSlug}，类型：skill）里存的那个文件夹。它只属于这一条记录，所以先读这条记录：该字段里每个文件都有 \`path\` 和 \`assetId\`（用 \`assets_read_text_lines\` 或 \`${AGENT_BRAND.cliPackage} assets read-lines\` 读正文），记录的其他字段是这件事的背景。要改技能时，上传新文件后只更新这个字段，其他文件的条目和 \`path\` 原样保留。其他记录的这个字段一律不要动。`,
  "zh-TW": (s) =>
    ` 要用的技能，是記錄 ${s.recordTitle ? `「${s.recordTitle}」` : ""}（recordId: ${s.recordId}）的「${s.fieldName}」欄位（fieldSlug: ${s.fieldSlug}，型別：skill）裡存的那個資料夾。它只屬於這一筆記錄，所以先讀這筆記錄：該欄位裡每個檔案都有 \`path\` 和 \`assetId\`（用 \`assets_read_text_lines\` 或 \`${AGENT_BRAND.cliPackage} assets read-lines\` 讀正文），記錄的其他欄位是這件事的背景。要改技能時，上傳新檔案後只更新這個欄位，其他檔案的項目和 \`path\` 原樣保留。其他記錄的這個欄位一律不要動。`,
  ja: (s) =>
    ` 使うスキルは、レコード ${s.recordTitle ? `「${s.recordTitle}」` : ""}（recordId: ${s.recordId}）の「${s.fieldName}」フィールド（fieldSlug: ${s.fieldSlug}、型：skill）に保存されたフォルダーです。このレコード専用なので、まずレコードを読んでください。フィールド内の各ファイルには \`path\` と \`assetId\` があり（本文は \`assets_read_text_lines\` または \`${AGENT_BRAND.cliPackage} assets read-lines\` で読めます）、レコードの他のフィールドはこの作業の背景情報です。スキルを変更するときは新しいファイルをアップロードしてこのフィールドだけを更新し、他のファイルの項目と \`path\` はそのまま残してください。他のレコードのこのフィールドには触れないでください。`,
  ko: (s) =>
    ` 사용할 스킬은 레코드 ${s.recordTitle ? `"${s.recordTitle}" ` : ""}(recordId: ${s.recordId})의 "${s.fieldName}" 필드 (fieldSlug: ${s.fieldSlug}, 유형: skill)에 저장된 폴더입니다. 이 레코드 전용이므로 먼저 레코드를 읽어 주세요. 필드의 각 파일에는 \`path\`와 \`assetId\`가 있고(본문은 \`assets_read_text_lines\` 또는 \`${AGENT_BRAND.cliPackage} assets read-lines\`로 읽음), 레코드의 다른 필드는 이 작업의 배경 정보입니다. 스킬을 바꿀 때는 새 파일을 업로드한 뒤 이 필드만 업데이트하고, 다른 파일의 항목과 \`path\`는 그대로 두세요. 다른 레코드의 이 필드는 건드리지 마세요.`,
  es: (s) =>
    ` La skill que debes usar es la carpeta de archivos guardada en el campo «${s.fieldName}» (fieldSlug: ${s.fieldSlug}, tipo: skill) del registro ${s.recordTitle ? `«${s.recordTitle}» ` : ""}(recordId: ${s.recordId}). Pertenece solo a este registro, así que lee primero el registro: cada archivo de ese campo tiene un \`path\` y un \`assetId\` (lee su texto con \`assets_read_text_lines\` o \`${AGENT_BRAND.cliPackage} assets read-lines\`), y los demás campos del registro son el contexto del trabajo. Para cambiar la skill, sube el archivo nuevo y actualiza solo este campo, dejando igual la entrada y el \`path\` de los demás archivos. No cambies nunca este campo en otro registro.`,
  pt: (s) =>
    ` A skill a usar é a pasta de arquivos guardada no campo “${s.fieldName}” (fieldSlug: ${s.fieldSlug}, tipo: skill) do registro ${s.recordTitle ? `“${s.recordTitle}” ` : ""}(recordId: ${s.recordId}). Ela pertence só a este registro, então leia primeiro o registro: cada arquivo desse campo tem um \`path\` e um \`assetId\` (leia o texto com \`assets_read_text_lines\` ou \`${AGENT_BRAND.cliPackage} assets read-lines\`), e os outros campos do registro são o contexto do trabalho. Para mudar a skill, envie o arquivo novo e atualize só este campo, mantendo a entrada e o \`path\` dos outros arquivos. Nunca mude este campo em outro registro.`,
  vi: (s) =>
    ` Kỹ năng cần dùng là thư mục tệp lưu trong trường “${s.fieldName}” (fieldSlug: ${s.fieldSlug}, kiểu: skill) của bản ghi ${s.recordTitle ? `“${s.recordTitle}” ` : ""}(recordId: ${s.recordId}). Kỹ năng này chỉ thuộc về bản ghi đó, nên hãy đọc bản ghi trước: mỗi tệp trong trường có \`path\` và \`assetId\` (đọc nội dung bằng \`assets_read_text_lines\` hoặc \`${AGENT_BRAND.cliPackage} assets read-lines\`), các trường khác của bản ghi là bối cảnh của công việc. Khi cần sửa kỹ năng, hãy tải tệp mới lên và chỉ cập nhật trường này, giữ nguyên mục và \`path\` của các tệp khác. Không bao giờ đổi trường này ở bản ghi khác.`,
  fr: (s) =>
    ` La compétence à utiliser est le dossier de fichiers stocké dans le champ « ${s.fieldName} » (fieldSlug: ${s.fieldSlug}, type : skill) de l'enregistrement ${s.recordTitle ? `« ${s.recordTitle} » ` : ""}(recordId: ${s.recordId}). Elle n'appartient qu'à cet enregistrement : lisez-le donc d'abord. Chaque fichier de ce champ a un \`path\` et un \`assetId\` (lisez son texte avec \`assets_read_text_lines\` ou \`${AGENT_BRAND.cliPackage} assets read-lines\`), et les autres champs de l'enregistrement donnent le contexte du travail. Pour modifier la compétence, importez le nouveau fichier et ne mettez à jour que ce champ, en gardant l'entrée et le \`path\` des autres fichiers. Ne modifiez jamais ce champ dans un autre enregistrement.`,
  de: (s) =>
    ` Der zu verwendende Skill ist der Ordner im Feld „${s.fieldName}“ (fieldSlug: ${s.fieldSlug}, Typ: skill) des Datensatzes ${s.recordTitle ? `„${s.recordTitle}“ ` : ""}(recordId: ${s.recordId}). Er gehört nur zu diesem Datensatz, lesen Sie also zuerst den Datensatz: Jede Datei in diesem Feld hat einen \`path\` und eine \`assetId\` (Text lesen mit \`assets_read_text_lines\` oder \`${AGENT_BRAND.cliPackage} assets read-lines\`), und die anderen Felder des Datensatzes sind der Hintergrund der Aufgabe. Um den Skill zu ändern, laden Sie die neue Datei hoch und aktualisieren nur dieses Feld; Eintrag und \`path\` der anderen Dateien bleiben unverändert. Ändern Sie dieses Feld nie in einem anderen Datensatz.`,
};

export const scopeLine = (locale: CoreLocale, scope: NodePromptScope): string => {
  const builders = SCOPE_LINES[locale];
  switch (scope.kind) {
    case "field":
      return builders.field(scope);
    case "record":
      return builders.record(scope);
    case "cell":
      return scope.fieldType === "skill" ? SKILL_CELL_LINES[locale](scope) : builders.cell(scope);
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
    return `Target: create something new in ${AGENT_BRAND.displayName}, ${where}${space}.`;
  },
  "zh-CN": (c) => {
    const where = c.parentNodeId
      ? `文件夹「${c.parentName ?? c.parentNodeId}」（nodeId: ${c.parentNodeId}）里`
      : "根目录下";
    const space = c.spaceId ? `空间「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）的` : "";
    return `目标：在 ${AGENT_BRAND.displayName} ${space}${where}新建内容。`;
  },
  "zh-TW": (c) => {
    const where = c.parentNodeId
      ? `資料夾「${c.parentName ?? c.parentNodeId}」（nodeId: ${c.parentNodeId}）裡`
      : "根目錄下";
    const space = c.spaceId ? `空間「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）的` : "";
    return `目標：在 ${AGENT_BRAND.displayName} ${space}${where}新建內容。`;
  },
  ja: (c) => {
    const where = c.parentNodeId
      ? `フォルダ「${c.parentName ?? c.parentNodeId}」（nodeId: ${c.parentNodeId}）の中`
      : "ルート直下";
    const space = c.spaceId
      ? `スペース「${c.spaceName ?? c.spaceId}」（spaceId: ${c.spaceId}）の`
      : "";
    return `対象：${AGENT_BRAND.displayName} の${space}${where}に新しく作成します。`;
  },
  ko: (c) => {
    const where = c.parentNodeId
      ? `폴더 "${c.parentName ?? c.parentNodeId}" (nodeId: ${c.parentNodeId}) 안`
      : "루트";
    const space = c.spaceId
      ? `스페이스 "${c.spaceName ?? c.spaceId}" (spaceId: ${c.spaceId})의 `
      : "";
    return `대상: ${AGENT_BRAND.displayName} ${space}${where}에 새로 만듭니다.`;
  },
  es: (c) => {
    const where = c.parentNodeId
      ? `dentro de la carpeta «${c.parentName ?? c.parentNodeId}» (nodeId: ${c.parentNodeId})`
      : "en la raíz";
    const space = c.spaceId
      ? ` del espacio «${c.spaceName ?? c.spaceId}» (spaceId: ${c.spaceId})`
      : "";
    return `Destino: crear algo nuevo en ${AGENT_BRAND.displayName}, ${where}${space}.`;
  },
  pt: (c) => {
    const where = c.parentNodeId
      ? `dentro da pasta “${c.parentName ?? c.parentNodeId}” (nodeId: ${c.parentNodeId})`
      : "na raiz";
    const space = c.spaceId
      ? ` do espaço “${c.spaceName ?? c.spaceId}” (spaceId: ${c.spaceId})`
      : "";
    return `Alvo: criar algo novo no ${AGENT_BRAND.displayName}, ${where}${space}.`;
  },
  vi: (c) => {
    const where = c.parentNodeId
      ? `bên trong thư mục “${c.parentName ?? c.parentNodeId}” (nodeId: ${c.parentNodeId})`
      : "ở thư mục gốc";
    const space = c.spaceId
      ? ` của không gian “${c.spaceName ?? c.spaceId}” (spaceId: ${c.spaceId})`
      : "";
    return `Đối tượng: tạo một mục mới trong ${AGENT_BRAND.displayName}, ${where}${space}.`;
  },
  fr: (c) => {
    const where = c.parentNodeId
      ? `dans le dossier « ${c.parentName ?? c.parentNodeId} » (nodeId: ${c.parentNodeId})`
      : "à la racine";
    const space = c.spaceId
      ? ` de l'espace « ${c.spaceName ?? c.spaceId} » (spaceId: ${c.spaceId})`
      : "";
    return `Cible : créer un nouvel élément dans ${AGENT_BRAND.displayName}, ${where}${space}.`;
  },
  de: (c) => {
    const where = c.parentNodeId
      ? `im Ordner „${c.parentName ?? c.parentNodeId}“ (nodeId: ${c.parentNodeId})`
      : "im Stammverzeichnis";
    const space = c.spaceId
      ? ` des Space „${c.spaceName ?? c.spaceId}“ (spaceId: ${c.spaceId})`
      : "";
    return `Ziel: etwas Neues in ${AGENT_BRAND.displayName} erstellen, ${where}${space}.`;
  },
};

/** The "create under folder X" target line — the create flow's locator. */
export const renderCreateTargetLine = (
  context: CreateNodePromptContext,
  locale: CoreLocale,
): string => CREATE_TARGET_LINE[locale](context);
