/**
 * Copy-pasteable Agent prompts, scoped to one node.
 *
 * Two deliberately different tiers (see `PromptTier`):
 *
 * - **capability** — grouped by what the prompt acts on (Content, Records, Fields,
 *   etc.). Most entries are derived straight from the node-type registry; a small
 *   set of type-specific, curated helpers can sit alongside those operations when
 *   the registry has no matching operation, such as reading a Doc without changing
 *   it.
 *
 * - **scenario** — human-shaped and *curated*: task-level things people actually
 *   ask for ("import a batch of data", "design the schema for me"), which usually
 *   span several operations. Hand-written per node type, and only for the types
 *   where it earns its keep; a type with no scenarios simply shows the capability
 *   tier.
 *
 * Every prompt is rendered with the concrete node + space already interpolated, so
 * the agent can locate the target without guessing.
 */

import {
  type CustomAgentPrompts,
  type CustomPromptDef,
  customAgentPromptsSchema,
} from "busabase-contract/contract/node-agent-prompt-schemas";
import {
  GENERIC_NODE_OPERATION_KINDS,
  getNodeType,
  listNodeTypes,
} from "busabase-contract/domains";
import { iStringParse } from "openlib/i18n/i-string";
import { AGENT_BRAND } from "../../../agent-brand";
import type { CoreLocale } from "../../../i18n";
import type { CoreI18nMessages } from "../../../i18n/messages";
import { operationLabelKeys } from "./change-request";
import { type AgentGuide, createGuide, nodeGuide } from "./node-guide";
import { CREATE_TARGET_LINE, scopeLine, TARGET_LINE } from "./node-prompt-target";
import { fillPromptSlots, hasPromptSlots } from "./prompt-slots";

export type PromptTier = "scenario" | "capability";
export type NodePromptSource = "built-in-scenario" | "custom-scenario" | "capability";

/**
 * What inside the node the prompts are about.
 *
 * The dialog is the same one at every level — what changes is the target line
 * (so the agent knows it is being pointed at ONE column or ONE record, not the
 * whole table) and which slice of the prompt set is worth showing there. A
 * column-level prompt listing "create a view" would just be noise.
 */
export type NodePromptScope =
  | { kind: "node" }
  | { kind: "field"; fieldName: string; fieldSlug: string; fieldType?: string }
  | { kind: "record"; recordId: string; recordTitle?: string }
  /**
   * ONE cell — this record's value for this field. Not the same as `field`
   * (that one means the column across every record) nor `record` (that one
   * means every field of this row); it is their intersection, and it is what
   * someone means when they point at a value on the record page and say "make
   * the agent change THIS".
   */
  | {
      kind: "cell";
      recordId: string;
      recordTitle?: string;
      fieldName: string;
      fieldSlug: string;
      fieldType?: string;
    };

export interface NodePromptContext {
  nodeType: string;
  nodeName: string;
  nodeId: string;
  spaceName?: string;
  spaceId?: string;
  /** Defaults to the whole node. */
  scope?: NodePromptScope;
  /**
   * This node's custom scenario prompts, already fetched and validated by the
   * caller (`nodes.getAgentPrompts`). They are appended after the node type's
   * built-in scenarios so product updates never erase the familiar defaults.
   *
   * Optional and safe to omit — that is also what a caller passes while the
   * fetch is still in flight — and the node then shows its type's default
   * scenarios, exactly as it did before this field existed. It used to be the
   * node's whole `metadata` bag with this key dug out of it; the value now has
   * its own column and its own read, so the bag is no longer involved.
   */
  customPrompts?: CustomAgentPrompts;
}

export interface NodePrompt {
  /** Structured existing-node target; create flows without a node keep ordinary text handoff. */
  nodeTarget?: { nodeId: string; nodeName: string; nodeType: string };
  /** Stable key — used for list selection and as the copy-state key. */
  key: string;
  tier: PromptTier;
  source: NodePromptSource;
  /** Original persisted key. Present only for a custom scenario. */
  customKey?: string;
  /** Localized, human-readable label shown in the list. */
  label: string;
  /** Localized group heading ("Records", "Fields", …) the list buckets this under. */
  group: string;
  /** The final, fully-interpolated text the user copies. */
  body: string;
  /**
   * The target line `body` was built around, and the merge/reply footer it ends
   * on — the framing the preview turns down so the task in between reads first.
   * Optional: a prompt built without them previews its whole body at full weight.
   */
  target?: string;
  footer?: string;
  /**
   * The short opening that stands in for `target`, `footer` and the connection check
   * when the host can name the node's agent address. `body` keeps the full text for
   * readers that cannot.
   */
  guide?: AgentGuide;
  /**
   * One short sentence saying what the person gets back — shown instead of the
   * prompt text, which sits behind "Show full prompt". Built-in scenarios only;
   * capabilities and custom prompts have none and show their label alone.
   */
  outcome?: string;
  /** `read-only` prompts carry no merge-policy sentence in their footer. */
  intent?: "read-only" | "change";
  /**
   * `body` before its fill-in blanks were resolved, present only when it has
   * any (see `prompt-slots.ts`). `body` itself always carries the defaults, so
   * every reader that ignores this field still gets clean, slot-free text.
   */
  bodyTemplate?: string;
}

// ── Shared framing ────────────────────────────────────────────────────────────

/**
 * Mutating prompts tell the agent not to pick a merge policy at all.
 *
 * This used to read "never merge it without my approval", which was written
 * when Busabase was positioned as approval-first. It no longer is: every write
 * is permission-aware (`shouldAutoMerge`, and see `contract/auto-merge.ts`) —
 * omitting `autoMerge` means "merge now if this actor has write access on the
 * target, otherwise queue for review", and the server decides. A blanket "never
 * merge" instruction pushed agents toward an explicit `autoMerge: false`, which
 * forces a review queue on someone who has write access and is exactly the
 * friction the permission-aware default removed — a person archiving one
 * duplicate record in their own workspace should not have to go approve it.
 *
 * So the instruction names the two things an agent must NOT decide on its own
 * (force a merge, force a review) and leaves the decision where it belongs. The
 * "don't approve what is already waiting" half is still real: with a
 * proposal-only key the change does queue, and approving it is the human's.
 *
 * Reply-language guidance stays separate because read-only prompts need it
 * without accidentally asking the agent to create a change.
 */
const MERGE_POLICY: Record<CoreLocale, string> = {
  en: `Submit the change and let ${AGENT_BRAND.displayName} apply my permissions — don't choose a merge policy yourself unless I ask for one, and don't approve a request that is already waiting on me.`,
  "zh-CN": `提交改动，让 ${AGENT_BRAND.displayName} 按我的权限来处理——除非我明确要求，否则不要自己指定合并策略，也不要去批准已经在等我处理的请求。`,
  "zh-TW": `提交變更，讓 ${AGENT_BRAND.displayName} 依我的權限處理——除非我明確要求，否則不要自己指定合併策略，也不要去核准已經在等我處理的請求。`,
  ja: `変更を提出し、マージするかどうかは私の権限に基づいて ${AGENT_BRAND.displayName} に任せてください。私が明示的に指示しない限り、マージ方針を自分で指定せず、すでに私の判断を待っているリクエストを承認しないでください。`,
  ko: "변경 사항을 제출하고, 병합 여부는 제 권한에 따라 Busabase가 처리하도록 맡겨 주세요. 제가 요청하지 않는 한 병합 정책을 직접 정하지 말고, 이미 제 확인을 기다리는 요청을 승인하지도 마세요.",
  es: `Envía el cambio y deja que ${AGENT_BRAND.displayName} aplique mis permisos: no elijas tú una política de fusión salvo que yo te la pida, y no apruebes una solicitud que ya esté esperando mi decisión.`,
  pt: `Envie a alteração e deixe o ${AGENT_BRAND.displayName} aplicar as minhas permissões — não escolha você mesmo uma política de mesclagem, a menos que eu peça, e não aprove uma solicitação que já esteja aguardando a minha decisão.`,
  vi: `Hãy gửi thay đổi và để ${AGENT_BRAND.displayName} áp dụng quyền của tôi — đừng tự chọn chính sách hợp nhất trừ khi tôi yêu cầu, và đừng phê duyệt yêu cầu đang chờ tôi xử lý.`,
  fr: `Soumettez la modification et laissez ${AGENT_BRAND.displayName} appliquer mes autorisations — ne choisissez pas vous-même de règle de fusion sauf si je vous le demande, et n'approuvez pas une demande qui attend déjà ma décision.`,
  de: `Reichen Sie die Änderung ein und lassen Sie ${AGENT_BRAND.displayName} meine Berechtigungen anwenden – wählen Sie nicht selbst eine Merge-Richtlinie, es sei denn, ich verlange es, und genehmigen Sie keine Anfrage, die bereits auf meine Entscheidung wartet.`,
};

const REPLY_LANGUAGE: Record<CoreLocale, string> = {
  en: "Reply to me in English.",
  "zh-CN": "请用简体中文回复我。",
  "zh-TW": "請用繁體中文回覆我。",
  ja: "日本語で返信してください。",
  ko: "한국어로 답변해 주세요.",
  es: "Responde en español.",
  pt: "Responda em português.",
  vi: "Hãy trả lời tôi bằng tiếng Việt.",
  fr: "Répondez-moi en français.",
  de: "Antworten Sie mir auf Deutsch.",
};

/**
 * The reply sentence for a caller that does not know the user's language — `playbooks.get`
 * without a `locale`. The body is then rendered in English, but telling the agent to *reply*
 * in English would override the language the user is actually speaking to it in.
 */
const REPLY_IN_USERS_LANGUAGE = "Reply in the user's language.";

export interface NodeAgentPromptsOptions {
  /**
   * `"user"` swaps the locale's "reply to me in <language>" sentence for
   * {@link REPLY_IN_USERS_LANGUAGE}. Defaults to `"locale"` — what the Ask Agent dialog sends,
   * because there the user's language is the dashboard's.
   */
  replyLanguage?: "locale" | "user";
}

/** Capability tier: one template per locale, filled with the translated op label. */
const CAPABILITY_TEMPLATE: Record<CoreLocale, (target: string, opLabel: string) => string> = {
  en: (target, opLabel) =>
    `${target}\n\nPerform this operation: ${opLabel}.\nInspect the node's current state first, then ask me for anything you still need.`,
  "zh-CN": (target, opLabel) =>
    `${target}\n\n请执行操作：${opLabel}。\n先查看该节点的当前状态，还缺什么信息就直接问我。`,
  "zh-TW": (target, opLabel) =>
    `${target}\n\n請執行操作：${opLabel}。\n先查看該節點的目前狀態，還缺什麼資訊就直接問我。`,
  ja: (target, opLabel) =>
    `${target}\n\n次の操作を実行してください：${opLabel}。\nまずノードの現在の状態を確認し、足りない情報があれば私に聞いてください。`,
  ko: (target, opLabel) =>
    `${target}\n\n다음 작업을 수행해 주세요: ${opLabel}.\n먼저 노드의 현재 상태를 확인하고, 더 필요한 정보가 있으면 저에게 물어봐 주세요.`,
  es: (target, opLabel) =>
    `${target}\n\nRealiza esta operación: ${opLabel}.\nPrimero revisa el estado actual del nodo y luego pídeme cualquier dato que aún te falte.`,
  pt: (target, opLabel) =>
    `${target}\n\nExecute esta operação: ${opLabel}.\nPrimeiro verifique o estado atual do nó e depois me peça qualquer informação que ainda faltar.`,
  vi: (target, opLabel) =>
    `${target}\n\nHãy thực hiện thao tác này: ${opLabel}.\nTrước tiên hãy xem trạng thái hiện tại của nút, rồi hỏi tôi bất cứ thông tin nào bạn còn thiếu.`,
  fr: (target, opLabel) =>
    `${target}\n\nEffectuez cette opération : ${opLabel}.\nExaminez d'abord l'état actuel du nœud, puis demandez-moi tout ce qu'il vous manque encore.`,
  de: (target, opLabel) =>
    `${target}\n\nFühren Sie diese Operation aus: ${opLabel}.\nPrüfen Sie zuerst den aktuellen Zustand des Knotens und fragen Sie mich dann nach allem, was Ihnen noch fehlt.`,
};

// ── Capability grouping ───────────────────────────────────────────────────────

/**
 * Which group heading an operation falls under. Keyed by the operation kind's
 * prefix so a plugin type's `myplugin_*` operations bucket under their own type
 * label instead of silently landing in "General".
 */
type GroupKey = "record" | "field" | "view" | "content" | "node" | "other";

const GROUP_LABELS: Record<CoreLocale, Record<GroupKey, string>> = {
  en: {
    record: "Records",
    field: "Fields",
    view: "Views",
    content: "Content",
    node: "General",
    other: "Other",
  },
  "zh-CN": {
    record: "记录",
    field: "字段",
    view: "视图",
    content: "内容",
    node: "通用",
    other: "其他",
  },
  "zh-TW": {
    record: "記錄",
    field: "欄位",
    view: "檢視",
    content: "內容",
    node: "通用",
    other: "其他",
  },
  ja: {
    record: "レコード",
    field: "フィールド",
    view: "ビュー",
    content: "コンテンツ",
    node: "共通",
    other: "その他",
  },
  ko: {
    record: "레코드",
    field: "필드",
    view: "뷰",
    content: "콘텐츠",
    node: "일반",
    other: "기타",
  },
  es: {
    record: "Registros",
    field: "Campos",
    view: "Vistas",
    content: "Contenido",
    node: "General",
    other: "Otros",
  },
  pt: {
    record: "Registros",
    field: "Campos",
    view: "Visualizações",
    content: "Conteúdo",
    node: "Geral",
    other: "Outros",
  },
  vi: {
    record: "Bản ghi",
    field: "Trường",
    view: "Chế độ xem",
    content: "Nội dung",
    node: "Chung",
    other: "Khác",
  },
  fr: {
    record: "Enregistrements",
    field: "Champs",
    view: "Vues",
    content: "Contenu",
    node: "Général",
    other: "Autres",
  },
  de: {
    record: "Datensätze",
    field: "Felder",
    view: "Ansichten",
    content: "Inhalt",
    node: "Allgemein",
    other: "Sonstiges",
  },
};

const groupOf = (kind: string): GroupKey => {
  if (kind.startsWith("record_layout_")) return "other";
  if (kind.startsWith("record_")) return "record";
  if (kind.startsWith("view_")) return "view";
  if (kind.startsWith("node_")) return "node";
  if (kind.includes("_field")) return "field";
  if (kind.includes("_file") || kind.endsWith("_update") || kind.includes("_metadata")) {
    return "content";
  }
  return "other";
};

/** Display order of the groups in the capability list. */
const GROUP_ORDER: GroupKey[] = ["record", "field", "view", "content", "other", "node"];

// ── Scenario tier (curated) ───────────────────────────────────────────────────

/**
 * Hand-written, task-shaped prompts per node type. Only the types where a
 * curated prompt genuinely beats the mechanical capability list are listed;
 * everything else falls through to the capability tier alone.
 *
 * `body` receives the already-built target line so every curated prompt stays
 * consistent about how it names the node.
 */
interface PromptDef {
  key: string;
  /** Defaults to `change` so a new prompt cannot silently bypass approval. */
  intent?: "read-only" | "change";
  label: Record<CoreLocale, string>;
  /** May declare fill-in blanks with `{{slot:…}}` (see `prompt-slots.ts`). */
  body: Record<CoreLocale, (target: string) => string>;
  /** "What you'll get", one short sentence — see `NodePrompt.outcome`. */
  outcome?: Record<CoreLocale, string>;
}

const BASE_SCENARIOS: PromptDef[] = [
  {
    key: "base-find",
    intent: "read-only",
    label: {
      en: "Find the records I mean",
      "zh-CN": "帮我找出符合条件的记录",
      "zh-TW": "幫我找出符合條件的記錄",
      ja: "条件に合うレコードを探す",
      ko: "조건에 맞는 레코드 찾기",
      es: "Encontrar los registros que busco",
      pt: "Encontrar os registros que quero",
      vi: "Tìm các bản ghi tôi cần",
      fr: "Trouver les enregistrements que je veux",
      de: "Die gewünschten Datensätze finden",
    },
    outcome: {
      en: "A list of the matching records, plus how the agent filtered them.",
      "zh-CN": "列出符合条件的记录，并说明是怎么筛的。",
      "zh-TW": "列出符合條件的記錄，並說明是怎麼篩的。",
      ja: "条件に合うレコードの一覧と、その絞り込み方の説明。",
      ko: "조건에 맞는 레코드 목록과 어떻게 필터링했는지에 대한 설명.",
      es: "Una lista de los registros que coinciden y cómo se filtraron.",
      pt: "Uma lista dos registros que batem, e como foram filtrados.",
      vi: "Danh sách các bản ghi phù hợp, kèm cách Agent đã lọc chúng.",
      fr: "La liste des enregistrements correspondants, et comment ils ont été filtrés.",
      de: "Eine Liste der passenden Datensätze und wie gefiltert wurde.",
    },
    body: {
      en: (t) =>
        `${t}\n\nI'll describe which records I want in plain language. Read the field schema first so you filter on the right fields, then show me the matching records and say how you filtered — I need to be able to tell a wrong filter from an empty result. Read-only; don't change anything.`,
      "zh-CN": (t) =>
        `${t}\n\n我会用大白话描述我想要哪些记录。请先读字段结构，确保你筛的是对的字段，然后把符合的记录列给我，并说明你是按什么条件筛的——我需要能分清"筛错了"和"确实没有"。只读，不要改动任何数据。`,
      "zh-TW": (t) =>
        `${t}\n\n我會用白話描述我想要哪些記錄。請先讀欄位結構，確保你篩的是對的欄位，然後把符合的記錄列給我，並說明你是按什麼條件篩的——我需要能分清「篩錯了」和「確實沒有」。唯讀，不要改動任何資料。`,
      ja: (t) =>
        `${t}\n\n欲しいレコードを普通の言葉で説明します。まずフィールド構成を読んで正しいフィールドで絞り込み、該当レコードを見せたうえで、どう絞り込んだかも教えてください——「条件を間違えた」のか「本当に無い」のかを私が区別できる必要があります。読み取り専用、データは変更しないでください。`,
      ko: (t) =>
        `${t}\n\n저는 원하는 레코드를 평소 말투로 설명할 거예요. 먼저 필드 구성을 읽어서 올바른 필드로 필터링한 다음, 조건에 맞는 레코드를 보여 주고 어떻게 필터링했는지도 알려 주세요. 필터를 잘못 건 것인지 정말 결과가 없는 것인지 제가 구분할 수 있어야 합니다. 읽기 전용이므로 아무것도 변경하지 마세요.`,
      es: (t) =>
        `${t}\n\nTe describiré con palabras normales qué registros quiero. Lee primero el esquema de campos para filtrar por los campos correctos, luego muéstrame los registros que coinciden y dime cómo filtraste: necesito poder distinguir un filtro equivocado de un resultado realmente vacío. Solo lectura; no cambies nada.`,
      pt: (t) =>
        `${t}\n\nVou descrever com palavras simples quais registros eu quero. Leia primeiro o esquema de campos para filtrar pelos campos certos, depois mostre os registros que correspondem e diga como você filtrou — preciso conseguir distinguir um filtro errado de um resultado realmente vazio. Somente leitura; não altere nada.`,
      vi: (t) =>
        `${t}\n\nTôi sẽ mô tả bằng lời thường những bản ghi tôi muốn. Trước tiên hãy đọc cấu trúc trường để lọc đúng trường, sau đó cho tôi xem các bản ghi khớp và cho biết bạn đã lọc như thế nào — tôi cần phân biệt được bộ lọc sai với kết quả thật sự trống. Chỉ đọc; đừng thay đổi gì.`,
      fr: (t) =>
        `${t}\n\nJe vais décrire en langage courant les enregistrements que je veux. Lisez d'abord le schéma des champs pour filtrer sur les bons champs, puis montrez-moi les enregistrements correspondants et dites-moi comment vous avez filtré — je dois pouvoir distinguer un mauvais filtre d'un résultat réellement vide. Lecture seule ; ne modifiez rien.`,
      de: (t) =>
        `${t}\n\nIch beschreibe in normalen Worten, welche Datensätze ich meine. Lesen Sie zuerst das Feldschema, damit Sie nach den richtigen Feldern filtern, zeigen Sie mir dann die passenden Datensätze und sagen Sie, wie Sie gefiltert haben – ich muss einen falschen Filter von einem tatsächlich leeren Ergebnis unterscheiden können. Nur lesen; ändern Sie nichts.`,
    },
  },
  {
    key: "base-bulk-import",
    label: {
      en: "Bulk-add records",
      "zh-CN": "批量录入数据",
      "zh-TW": "批次錄入資料",
      ja: "レコードを一括追加",
      ko: "레코드 일괄 추가",
      es: "Añadir registros en bloque",
      pt: "Adicionar registros em lote",
      vi: "Thêm hàng loạt bản ghi",
      fr: "Ajouter des enregistrements en masse",
      de: "Datensätze in großer Zahl hinzufügen",
    },
    outcome: {
      en: "Your data added as records, with likely duplicates checked with you first.",
      "zh-CN": "你的数据录入成记录，疑似重复的会先问过你。",
      "zh-TW": "你的資料錄入成記錄，疑似重複的會先問過你。",
      ja: "データがレコードとして追加され、重複らしきものは先に確認されます。",
      ko: "데이터가 레코드로 추가되고, 중복으로 보이는 것은 먼저 확인받습니다.",
      es: "Tus datos añadidos como registros; los posibles duplicados se consultan antes.",
      pt: "Seus dados adicionados como registros; possíveis duplicados são confirmados antes.",
      vi: "Dữ liệu của bạn được thêm thành bản ghi; bản trùng nghi ngờ sẽ được hỏi trước.",
      fr: "Vos données ajoutées en enregistrements, les doublons probables vous étant soumis d'abord.",
      de: "Ihre Daten als Datensätze, mögliche Duplikate werden vorher mit Ihnen geklärt.",
    },
    body: {
      en: (t) =>
        `${t}\n\nI want to bulk-add records. Read the field schema first, then map what I give you onto those fields. Flag anything that looks like a duplicate of an existing record and ask me before writing it.`,
      "zh-CN": (t) =>
        `${t}\n\n我要批量录入数据。请先读取字段结构，再把我给你的内容按字段对应填好。遇到疑似和已有记录重复的，先问我再写入。`,
      "zh-TW": (t) =>
        `${t}\n\n我要批次錄入資料。請先讀取欄位結構，再把我給你的內容按欄位對應填好。遇到疑似和既有記錄重複的，先問我再寫入。`,
      ja: (t) =>
        `${t}\n\nレコードを一括で追加したいです。まずフィールド構成を読み取り、私が渡す内容を各フィールドに対応付けてください。既存レコードと重複しそうなものは、書き込む前に私に確認してください。`,
      ko: (t) =>
        `${t}\n\n레코드를 일괄로 추가하고 싶어요. 먼저 필드 구성을 읽고, 제가 드리는 내용을 각 필드에 맞춰 매핑해 주세요. 기존 레코드와 중복으로 보이는 항목은 쓰기 전에 저에게 먼저 확인해 주세요.`,
      es: (t) =>
        `${t}\n\nQuiero añadir registros en bloque. Lee primero el esquema de campos y luego asigna lo que te dé a esos campos. Señala todo lo que parezca un duplicado de un registro existente y pregúntame antes de escribirlo.`,
      pt: (t) =>
        `${t}\n\nQuero adicionar registros em lote. Leia primeiro o esquema de campos e depois mapeie o que eu passar para esses campos. Sinalize tudo que parecer duplicata de um registro existente e me pergunte antes de gravar.`,
      vi: (t) =>
        `${t}\n\nTôi muốn thêm hàng loạt bản ghi. Trước tiên hãy đọc cấu trúc trường, rồi ánh xạ những gì tôi đưa cho bạn vào các trường đó. Nếu có gì trông như trùng với một bản ghi đã có, hãy đánh dấu và hỏi tôi trước khi ghi.`,
      fr: (t) =>
        `${t}\n\nJe veux ajouter des enregistrements en masse. Lisez d'abord le schéma des champs, puis associez ce que je vous donne à ces champs. Signalez tout ce qui ressemble à un doublon d'un enregistrement existant et demandez-moi avant de l'écrire.`,
      de: (t) =>
        `${t}\n\nIch möchte Datensätze in großer Zahl hinzufügen. Lesen Sie zuerst das Feldschema und ordnen Sie dann das, was ich Ihnen gebe, diesen Feldern zu. Markieren Sie alles, was wie ein Duplikat eines vorhandenen Datensatzes aussieht, und fragen Sie mich, bevor Sie es schreiben.`,
    },
  },
  {
    key: "base-practice-record",
    label: {
      en: "Create a practice record",
      "zh-CN": "创建一条练习记录",
      "zh-TW": "建立一筆練習記錄",
      ja: "練習用レコードを作る",
      ko: "연습용 레코드 만들기",
      es: "Crear un registro de práctica",
      pt: "Criar um registro de prática",
      vi: "Tạo bản ghi thực hành",
      fr: "Créer un enregistrement d’exercice",
      de: "Übungsdatensatz erstellen",
    },
    outcome: {
      en: "One clearly fictional example, explained field by field, for you to approve before it is saved.",
      "zh-CN": "一条标明虚构的示例，逐字段解释，你确认后才保存。",
      "zh-TW": "一筆標明虛構的範例，逐欄位解釋，你確認後才儲存。",
      ja: "架空と明示された例を項目ごとに説明し、確認してから保存します。",
      ko: "가상 데이터라고 표시한 예시를 필드별로 설명하고 확인받은 뒤 저장합니다.",
      es: "Un ejemplo marcado como ficticio, explicado campo por campo, que aprobarás antes de guardar.",
      pt: "Um exemplo identificado como fictício, explicado campo a campo, para aprovar antes de salvar.",
      vi: "Một ví dụ ghi rõ là hư cấu, giải thích từng trường và chờ bạn duyệt trước khi lưu.",
      fr: "Un exemple indiqué comme fictif, expliqué champ par champ, à approuver avant enregistrement.",
      de: "Ein ausdrücklich fiktives Beispiel mit Erklärung je Feld, das Sie vor dem Speichern bestätigen.",
    },
    body: {
      en: (t) =>
        `${t}\n\nI want one fictional practice record to learn how this table works. Read its fields, field help, and any template skill first. Propose one example and explain each field. Put “Fictional demo” in its primary name. Use only valid field values; leave attachments and relations empty unless I supply actual files or choose existing records. Do not invent real product facts, image URLs, or certificates. Show me the example first and wait for my confirmation before saving it. Do not change existing records or publish anything.`,
      "zh-CN": (t) =>
        `${t}\n\n我要一条虚构的练习记录，学习这张表怎么填。请先读取字段、填写说明和适用的模板手册，再给出一条示例，逐字段解释。主名称注明「虚构演示」。只使用字段允许的值；附件和关联留空，除非我提供真实文件或选定已有记录。不要编造真实商品资料、图片链接或证书。先展示示例，等我确认后再保存，不改已有记录，也不发布任何内容。`,
      "zh-TW": (t) =>
        `${t}\n\n我要一筆虛構的練習記錄，學習這張表怎麼填。請先讀取欄位、填寫說明和適用的範本手冊，再給出一筆範例，逐欄位解釋。主要名稱註明「虛構示範」。只使用欄位允許的值；附件和關聯留空，除非我提供真實檔案或選定既有記錄。不要編造真實商品資料、圖片連結或證書。先展示範例，等我確認後再儲存，不改既有記錄，也不發佈任何內容。`,
      ja: (t) =>
        `${t}\n\nこの表の入力方法を学ぶため、架空の練習用レコードを1件希望します。まずフィールド、入力ヘルプ、該当テンプレートの手順を読み、例を1件提案して項目ごとに説明してください。主な名前に「架空デモ」と明記してください。有効な値だけを使い、私がファイルや既存レコードを指定しない限り添付と関連は空欄にしてください。実際の商品情報、画像URL、証明書を捏造しないでください。先に例を見せ、保存は私の確認を待ってください。既存データの変更や公開はしないでください。`,
      ko: (t) =>
        `${t}\n\n이 표의 입력 방법을 배우기 위한 가상의 연습용 레코드 한 개를 원합니다. 먼저 필드, 입력 도움말, 해당 템플릿 지침을 읽고 예시를 제안하며 필드별로 설명하세요. 기본 이름에 “가상 데모”라고 표시하세요. 유효한 값만 사용하고, 제가 파일이나 기존 레코드를 지정하지 않으면 첨부와 관계 필드는 비워 두세요. 실제 상품 정보, 이미지 URL, 인증서를 꾸며내지 마세요. 예시를 먼저 보여 주고 저장 전에 제 확인을 기다리세요. 기존 레코드를 변경하거나 공개하지 마세요.`,
      es: (t) =>
        `${t}\n\nQuiero un registro ficticio de práctica para aprender a rellenar esta tabla. Lee primero los campos, su ayuda y las instrucciones de la plantilla. Propón un ejemplo y explica cada campo. Marca el nombre principal como “Demo ficticia”. Usa valores válidos; deja vacíos adjuntos y relaciones salvo que aporte archivos o elija registros existentes. No inventes datos reales de productos, URL de imágenes ni certificados. Muéstrame el ejemplo y espera mi confirmación antes de guardarlo. No modifiques registros existentes ni publiques nada.`,
      pt: (t) =>
        `${t}\n\nQuero um registro fictício de prática para aprender a preencher esta tabela. Leia primeiro os campos, suas orientações e as instruções do modelo. Proponha um exemplo e explique cada campo. Marque o nome principal como “Demo fictícia”. Use valores válidos; deixe anexos e relações vazios, a menos que eu forneça arquivos ou escolha registros existentes. Não invente dados reais de produtos, URLs de imagens ou certificados. Mostre o exemplo e espere minha confirmação antes de salvar. Não altere registros existentes nem publique nada.`,
      vi: (t) =>
        `${t}\n\nTôi muốn một bản ghi thực hành hư cấu để học cách điền bảng này. Trước tiên hãy đọc các trường, hướng dẫn điền và kỹ năng của mẫu. Đề xuất một ví dụ và giải thích từng trường. Ghi “Demo hư cấu” trong tên chính. Chỉ dùng giá trị hợp lệ; để trống tệp đính kèm và liên kết trừ khi tôi cung cấp tệp hoặc chọn bản ghi có sẵn. Không bịa thông tin sản phẩm thật, URL ảnh hay chứng chỉ. Cho tôi xem ví dụ và đợi xác nhận trước khi lưu. Không sửa bản ghi cũ hoặc xuất bản nội dung.`,
      fr: (t) =>
        `${t}\n\nJe souhaite un enregistrement fictif d’exercice pour apprendre à remplir cette table. Lisez d’abord les champs, leur aide et les consignes du modèle. Proposez un exemple et expliquez chaque champ. Ajoutez « Démo fictive » au nom principal. Utilisez des valeurs valides ; laissez pièces jointes et relations vides sauf si je fournis des fichiers ou sélectionne des enregistrements existants. N’inventez pas de faits sur des produits réels, d’URL d’images ou de certificats. Montrez l’exemple et attendez ma confirmation avant de l’enregistrer. Ne modifiez pas les données existantes et ne publiez rien.`,
      de: (t) =>
        `${t}\n\nIch möchte einen fiktiven Übungsdatensatz, um diese Tabelle ausfüllen zu lernen. Lesen Sie zuerst die Felder, die Feldhilfen und die Vorlagenanleitung. Schlagen Sie ein Beispiel vor und erklären Sie jedes Feld. Kennzeichnen Sie den Hauptnamen mit „Fiktive Demo“. Verwenden Sie gültige Werte; lassen Sie Anhänge und Beziehungen leer, sofern ich keine Dateien oder vorhandenen Datensätze auswähle. Erfinden Sie keine echten Produktangaben, Bild-URLs oder Zertifikate. Zeigen Sie zuerst das Beispiel und warten Sie vor dem Speichern auf meine Bestätigung. Ändern Sie keine vorhandenen Daten und veröffentlichen Sie nichts.`,
    },
  },
  {
    key: "base-design-schema",
    label: {
      en: "Design the schema for me",
      "zh-CN": "帮我设计表结构",
      "zh-TW": "幫我設計表結構",
      ja: "スキーマを設計してもらう",
      ko: "스키마 설계 맡기기",
      es: "Diseñar el esquema por mí",
      pt: "Projetar o esquema para mim",
      vi: "Thiết kế cấu trúc giúp tôi",
      fr: "Concevoir le schéma pour moi",
      de: "Das Schema für mich entwerfen",
    },
    outcome: {
      en: "A proposed set of fields to approve before anything is created.",
      "zh-CN": "一份字段设计方案，你确认后才会创建。",
      "zh-TW": "一份欄位設計方案，你確認後才會建立。",
      ja: "フィールド構成の提案。承認するまで何も作成されません。",
      ko: "필드 구성 제안. 승인하기 전에는 아무것도 만들지 않습니다.",
      es: "Una propuesta de campos que apruebas antes de que se cree nada.",
      pt: "Uma proposta de campos para você aprovar antes de criar qualquer coisa.",
      vi: "Một đề xuất các trường để bạn duyệt trước khi tạo bất cứ thứ gì.",
      fr: "Une proposition de champs à approuver avant toute création.",
      de: "Ein Vorschlag für die Felder, den Sie freigeben, bevor etwas angelegt wird.",
    },
    body: {
      en: (t) =>
        `${t}\n\nI'll describe what I need to track. Propose a field schema for it — field names, types, and why each one — and show me the proposal before creating or changing any field.`,
      "zh-CN": (t) =>
        `${t}\n\n我会描述我要记录什么。请据此设计字段结构——字段名、类型、以及每个字段的理由——先把方案给我看，我确认后再新建或修改字段。`,
      "zh-TW": (t) =>
        `${t}\n\n我會描述我要記錄什麼。請據此設計欄位結構——欄位名、型別、以及每個欄位的理由——先把方案給我看，我確認後再新增或修改欄位。`,
      ja: (t) =>
        `${t}\n\n何を管理したいかを説明します。それに合うフィールド構成（名前・型・各フィールドの理由）を提案し、実際に作成・変更する前に必ず案を見せてください。`,
      ko: (t) =>
        `${t}\n\n제가 관리하려는 내용을 설명할게요. 그에 맞는 필드 구성(필드 이름, 유형, 각 필드가 필요한 이유)을 제안하고, 필드를 만들거나 바꾸기 전에 반드시 제안서를 먼저 보여 주세요.`,
      es: (t) =>
        `${t}\n\nTe describiré qué necesito registrar. Propón un esquema de campos para ello (nombres de campo, tipos y el porqué de cada uno) y enséñame la propuesta antes de crear o cambiar ningún campo.`,
      pt: (t) =>
        `${t}\n\nVou descrever o que preciso acompanhar. Proponha um esquema de campos para isso — nomes de campo, tipos e o motivo de cada um — e me mostre a proposta antes de criar ou alterar qualquer campo.`,
      vi: (t) =>
        `${t}\n\nTôi sẽ mô tả những gì tôi cần theo dõi. Hãy đề xuất một cấu trúc trường cho việc đó — tên trường, kiểu và lý do cho từng trường — và cho tôi xem đề xuất trước khi tạo hoặc thay đổi bất kỳ trường nào.`,
      fr: (t) =>
        `${t}\n\nJe vais décrire ce que je dois suivre. Proposez-moi un schéma de champs adapté — noms des champs, types et raison d'être de chacun — et montrez-moi la proposition avant de créer ou de modifier le moindre champ.`,
      de: (t) =>
        `${t}\n\nIch beschreibe, was ich erfassen muss. Schlagen Sie dafür ein Feldschema vor – Feldnamen, Typen und wozu jedes Feld dient – und zeigen Sie mir den Vorschlag, bevor Sie ein Feld anlegen oder ändern.`,
    },
  },
  {
    key: "base-dedupe",
    label: {
      en: "Find and clean duplicates",
      "zh-CN": "清理重复记录",
      "zh-TW": "清理重複記錄",
      ja: "重複レコードを整理",
      ko: "중복 레코드 정리",
      es: "Encontrar y limpiar duplicados",
      pt: "Encontrar e limpar duplicatas",
      vi: "Tìm và dọn bản ghi trùng lặp",
      fr: "Trouver et nettoyer les doublons",
      de: "Duplikate finden und bereinigen",
    },
    outcome: {
      en: "The duplicate groups found, and a merge plan nothing happens to until you pick.",
      "zh-CN": "找出的重复组和合并方案，你选定前不会改动。",
      "zh-TW": "找出的重複組和合併方案，你選定前不會改動。",
      ja: "見つかった重複グループと統合案。選ぶまで何も変更されません。",
      ko: "찾아낸 중복 묶음과 병합 계획. 고르기 전에는 아무것도 바뀌지 않습니다.",
      es: "Los grupos de duplicados y un plan de fusión; nada cambia hasta que elijas.",
      pt: "Os grupos de duplicados e um plano de mesclagem; nada muda até você escolher.",
      vi: "Các nhóm trùng lặp và phương án gộp; không gì thay đổi cho đến khi bạn chọn.",
      fr: "Les groupes de doublons et un plan de fusion ; rien ne change avant votre choix.",
      de: "Die gefundenen Duplikate und ein Zusammenführungsplan; nichts ändert sich vor Ihrer Wahl.",
    },
    body: {
      en: (t) =>
        `${t}\n\nScan the records for duplicates and near-duplicates. List what you found and how you'd merge or remove each group — don't change anything until I pick.`,
      "zh-CN": (t) =>
        `${t}\n\n请扫描记录里的重复项和近似重复项。列出你找到的分组，以及每组你打算怎么合并或删除——在我挑选之前不要动任何数据。`,
      "zh-TW": (t) =>
        `${t}\n\n請掃描記錄裡的重複項和近似重複項。列出你找到的分組，以及每組你打算怎麼合併或刪除——在我挑選之前不要動任何資料。`,
      ja: (t) =>
        `${t}\n\nレコード内の重複・類似重複を洗い出してください。見つかったグループと、それぞれをどう統合・削除するつもりかを提示し、私が選ぶまでは何も変更しないでください。`,
      ko: (t) =>
        `${t}\n\n레코드에서 중복 및 유사 중복을 찾아 주세요. 찾은 그룹과 각 그룹을 어떻게 병합하거나 삭제할지 정리해서 보여 주시고, 제가 선택하기 전에는 아무것도 변경하지 마세요.`,
      es: (t) =>
        `${t}\n\nRevisa los registros en busca de duplicados y casi duplicados. Enumera lo que encuentres y cómo fusionarías o eliminarías cada grupo; no cambies nada hasta que yo elija.`,
      pt: (t) =>
        `${t}\n\nAnalise os registros em busca de duplicatas e quase-duplicatas. Liste o que encontrou e como você mesclaria ou removeria cada grupo — não altere nada até eu escolher.`,
      vi: (t) =>
        `${t}\n\nHãy quét các bản ghi để tìm bản trùng và gần trùng. Liệt kê những gì bạn tìm thấy và cách bạn sẽ hợp nhất hoặc xóa từng nhóm — đừng thay đổi gì cho đến khi tôi chọn.`,
      fr: (t) =>
        `${t}\n\nAnalysez les enregistrements pour repérer les doublons et quasi-doublons. Listez ce que vous avez trouvé et comment vous fusionneriez ou supprimeriez chaque groupe — ne modifiez rien tant que je n'ai pas choisi.`,
      de: (t) =>
        `${t}\n\nDurchsuchen Sie die Datensätze nach Duplikaten und Beinahe-Duplikaten. Listen Sie auf, was Sie gefunden haben und wie Sie jede Gruppe zusammenführen oder entfernen würden – ändern Sie nichts, bevor ich entschieden habe.`,
    },
  },
  {
    key: "base-summarize",
    intent: "read-only",
    label: {
      en: "Summarize and report",
      "zh-CN": "汇总分析并出报告",
      "zh-TW": "彙總分析並出報告",
      ja: "集計してレポート",
      ko: "요약하고 보고서 만들기",
      es: "Resumir y hacer un informe",
      pt: "Resumir e gerar um relatório",
      vi: "Tổng hợp và làm báo cáo",
      fr: "Résumer et faire un rapport",
      de: "Zusammenfassen und Bericht erstellen",
    },
    outcome: {
      en: "A summary at the length you pick: key numbers, patterns and anything odd.",
      "zh-CN": "按你选的篇幅出一份汇总：关键数字、规律和异常。",
      "zh-TW": "按你選的篇幅出一份彙總：關鍵數字、規律和異常。",
      ja: "選んだ長さの要約：主要な数字、傾向、気になる点。",
      ko: "원하는 길이의 요약: 핵심 수치, 패턴, 이상한 부분.",
      es: "Un resumen con la extensión que elijas: cifras clave, patrones y rarezas.",
      pt: "Um resumo no tamanho que você escolher: números-chave, padrões e o que destoa.",
      vi: "Bản tổng hợp theo độ dài bạn chọn: số liệu chính, xu hướng và điểm bất thường.",
      fr: "Une synthèse à la longueur choisie : chiffres clés, tendances et anomalies.",
      de: "Eine Zusammenfassung in der gewählten Länge: Kennzahlen, Muster, Auffälliges.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead the records and give me a summary: the key numbers, notable patterns, and anything that looks off. Length: {{slot:Length|a few bullet points|a few bullet points,one short paragraph,a detailed report}}. This is read-only — don't modify the data.`,
      "zh-CN": (t) =>
        `${t}\n\n请阅读记录并给我一份总结：关键数字、值得注意的规律、以及看起来不对劲的地方。篇幅：{{slot:篇幅|几个要点|几个要点,一小段话,一份详细报告}}。这是只读任务——不要修改数据。`,
      "zh-TW": (t) =>
        `${t}\n\n請閱讀記錄並給我一份總結：關鍵數字、值得注意的規律、以及看起來不對勁的地方。篇幅：{{slot:篇幅|幾個重點|幾個重點,一小段話,一份詳細報告}}。這是唯讀任務——不要修改資料。`,
      ja: (t) =>
        `${t}\n\nレコードを読んで要約してください：主要な数値、目立つ傾向、そして違和感のある点。分量：{{slot:分量|箇条書き数点|箇条書き数点,短い段落ひとつ,詳しいレポート}}。これは読み取り専用です——データを変更しないでください。`,
      ko: (t) =>
        `${t}\n\n레코드를 읽고 요약해 주세요. 핵심 수치, 눈에 띄는 패턴, 이상해 보이는 점을 알려 주세요. 분량: {{slot:분량|요점 몇 개|요점 몇 개,짧은 한 단락,자세한 보고서}}. 읽기 전용 작업이므로 데이터를 수정하지 마세요.`,
      es: (t) =>
        `${t}\n\nLee los registros y hazme un resumen: las cifras clave, los patrones destacables y cualquier cosa que parezca rara. Extensión: {{slot:Extensión|unos pocos puntos|unos pocos puntos,un párrafo corto,un informe detallado}}. Es solo lectura: no modifiques los datos.`,
      pt: (t) =>
        `${t}\n\nLeia os registros e me dê um resumo: os números principais, padrões relevantes e qualquer coisa que pareça estranha. Tamanho: {{slot:Tamanho|alguns tópicos|alguns tópicos,um parágrafo curto,um relatório detalhado}}. É somente leitura — não modifique os dados.`,
      vi: (t) =>
        `${t}\n\nHãy đọc các bản ghi và tóm tắt cho tôi: các con số chính, những xu hướng đáng chú ý và bất cứ điều gì trông bất thường. Độ dài: {{slot:Độ dài|vài gạch đầu dòng|vài gạch đầu dòng,một đoạn ngắn,một báo cáo chi tiết}}. Đây là tác vụ chỉ đọc — đừng sửa dữ liệu.`,
      fr: (t) =>
        `${t}\n\nLisez les enregistrements et faites-m'en un résumé : les chiffres clés, les tendances notables et tout ce qui semble anormal. Longueur : {{slot:Longueur|quelques puces|quelques puces,un court paragraphe,un rapport détaillé}}. C'est en lecture seule — ne modifiez pas les données.`,
      de: (t) =>
        `${t}\n\nLesen Sie die Datensätze und geben Sie mir eine Zusammenfassung: die wichtigsten Zahlen, auffällige Muster und alles, was seltsam aussieht. Umfang: {{slot:Umfang|ein paar Stichpunkte|ein paar Stichpunkte,ein kurzer Absatz,ein ausführlicher Bericht}}. Das ist nur lesend – ändern Sie die Daten nicht.`,
    },
  },
];

const DOC_READ_PROMPT: PromptDef = {
  key: "doc-read",
  intent: "read-only",
  label: {
    en: "Read doc",
    "zh-CN": "读取文档",
    "zh-TW": "讀取文件",
    ja: "文書を読む",
    ko: "문서 읽기",
    es: "Leer documento",
    pt: "Ler documento",
    vi: "Đọc tài liệu",
    fr: "Lire le document",
    de: "Dokument lesen",
  },
  outcome: {
    en: "The agent reads the whole doc and is ready for your next request.",
    "zh-CN": "智能体读完整篇文档，准备好接你的下一个要求。",
    "zh-TW": "Agent 讀完整篇文件，準備好接你的下一個要求。",
    ja: "Agent が文書全体を読み、次の依頼に備えます。",
    ko: "Agent가 문서 전체를 읽고 다음 요청을 기다립니다.",
    es: "El agente lee todo el documento y queda listo para tu siguiente petición.",
    pt: "O agente lê o documento inteiro e fica pronto para o seu próximo pedido.",
    vi: "Agent đọc hết tài liệu và sẵn sàng cho yêu cầu tiếp theo của bạn.",
    fr: "L'agent lit tout le document et se tient prêt pour votre prochaine demande.",
    de: "Der Agent liest das ganze Dokument und ist bereit für Ihre nächste Anfrage.",
  },
  body: {
    en: (t) =>
      `${t}\n\nRead this document's current content in full and keep it in context for my next request. This is a read-only task: do not modify the document, create a ChangeRequest, or merge anything. After reading it, briefly confirm that you are ready.`,
    "zh-CN": (t) =>
      `${t}\n\n请完整读取这篇文档的当前内容，并将它保留为我下一步要求的上下文。这是只读任务：不要修改文档，不要创建 ChangeRequest，也不要合并任何内容。读完后，简短确认你已经准备好。`,
    "zh-TW": (t) =>
      `${t}\n\n請完整讀取這篇文件的目前內容，並將它保留為我下一步要求的上下文。這是唯讀任務：不要修改文件，不要建立 ChangeRequest，也不要合併任何內容。讀完後，簡短確認你已經準備好。`,
    ja: (t) =>
      `${t}\n\nこの文書の現在の内容をすべて読み、次の依頼のためにコンテキストとして保持してください。これは読み取り専用のタスクです。文書を変更したり、ChangeRequest を作成したり、何かをマージしたりしないでください。読み終えたら、準備ができたことを簡潔に確認してください。`,
    ko: (t) =>
      `${t}\n\n이 문서의 현재 내용을 처음부터 끝까지 읽고, 제 다음 요청을 위해 컨텍스트로 유지해 주세요. 읽기 전용 작업입니다. 문서를 수정하거나 ChangeRequest를 만들거나 무언가를 병합하지 마세요. 다 읽은 뒤에는 준비되었음을 간단히 알려 주세요.`,
    es: (t) =>
      `${t}\n\nLee el contenido actual de este documento completo y mantenlo en contexto para mi siguiente petición. Es una tarea de solo lectura: no modifiques el documento, no crees ninguna ChangeRequest ni fusiones nada. Cuando termines de leerlo, confirma brevemente que estás listo.`,
    pt: (t) =>
      `${t}\n\nLeia o conteúdo atual deste documento por completo e mantenha-o em contexto para o meu próximo pedido. Esta é uma tarefa somente de leitura: não modifique o documento, não crie nenhuma ChangeRequest nem mescle nada. Depois de ler, confirme brevemente que você está pronto.`,
    vi: (t) =>
      `${t}\n\nHãy đọc toàn bộ nội dung hiện tại của tài liệu này và giữ nó trong ngữ cảnh cho yêu cầu tiếp theo của tôi. Đây là tác vụ chỉ đọc: đừng sửa tài liệu, đừng tạo ChangeRequest và đừng hợp nhất bất cứ thứ gì. Đọc xong, hãy xác nhận ngắn gọn là bạn đã sẵn sàng.`,
    fr: (t) =>
      `${t}\n\nLisez en entier le contenu actuel de ce document et gardez-le en contexte pour ma prochaine demande. Il s'agit d'une tâche en lecture seule : ne modifiez pas le document, ne créez pas de ChangeRequest et ne fusionnez rien. Après l'avoir lu, confirmez brièvement que vous êtes prêt.`,
    de: (t) =>
      `${t}\n\nLesen Sie den aktuellen Inhalt dieses Dokuments vollständig und behalten Sie ihn für meine nächste Anfrage im Kontext. Das ist eine reine Leseaufgabe: Ändern Sie das Dokument nicht, erstellen Sie keine ChangeRequest und führen Sie nichts zusammen. Bestätigen Sie nach dem Lesen kurz, dass Sie bereit sind.`,
  },
};

const DOC_SCENARIOS: PromptDef[] = [
  {
    key: "doc-ask",
    intent: "read-only",
    label: {
      en: "Answer my question from this doc",
      "zh-CN": "根据这篇文档回答我",
      "zh-TW": "根據這篇文件回答我",
      ja: "この文書に基づいて答えて",
      ko: "이 문서를 바탕으로 답해 주기",
      es: "Responder a mi pregunta con este documento",
      pt: "Responder à minha pergunta com base neste documento",
      vi: "Trả lời câu hỏi của tôi dựa trên tài liệu này",
      fr: "Répondre à ma question à partir de ce document",
      de: "Meine Frage anhand dieses Dokuments beantworten",
    },
    outcome: {
      en: "An answer drawn only from this doc, with the passage it relies on.",
      "zh-CN": "只依据这篇文档的回答，并附上引用的原文。",
      "zh-TW": "只依據這篇文件的回答，並附上引用的原文。",
      ja: "この文書だけに基づく回答と、その根拠となる箇所。",
      ko: "이 문서에만 근거한 답변과 근거가 된 부분.",
      es: "Una respuesta basada solo en este documento, con el fragmento que la respalda.",
      pt: "Uma resposta baseada só neste documento, com o trecho que a sustenta.",
      vi: "Câu trả lời chỉ dựa trên tài liệu này, kèm đoạn trích làm căn cứ.",
      fr: "Une réponse tirée uniquement de ce document, avec le passage cité.",
      de: "Eine Antwort nur aus diesem Dokument, mit der zitierten Textstelle.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead this doc, then answer the question I ask next using only what it actually says. Quote the part you are relying on. If the doc does not answer it, say so instead of filling the gap from your own knowledge. Read-only.`,
      "zh-CN": (t) =>
        `${t}\n\n请读这篇文档，然后只依据它里面真正写了的内容回答我接下来的问题，并引用你依据的那一段。如果文档里没写，就直接说没写，不要用你自己的知识补上。只读，不要改动。`,
      "zh-TW": (t) =>
        `${t}\n\n請讀這篇文件，然後只依據它裡面真正寫了的內容回答我接下來的問題，並引用你依據的那一段。如果文件裡沒寫，就直接說沒寫，不要用你自己的知識補上。唯讀，不要改動。`,
      ja: (t) =>
        `${t}\n\nこの文書を読み、次の質問には文書に実際に書かれている内容だけで答えてください。根拠にした箇所を引用してください。文書が答えていない場合は、自分の知識で埋めずに「書かれていない」と伝えてください。読み取り専用です。`,
      ko: (t) =>
        `${t}\n\n이 문서를 읽고, 제가 다음에 하는 질문에 문서에 실제로 적힌 내용만으로 답해 주세요. 근거로 삼은 부분을 인용해 주세요. 문서에 답이 없으면 자신의 지식으로 빈틈을 메우지 말고 없다고 말해 주세요. 읽기 전용입니다.`,
      es: (t) =>
        `${t}\n\nLee este documento y luego responde a la pregunta que te haga a continuación usando solo lo que dice realmente. Cita la parte en la que te apoyas. Si el documento no la responde, dilo en lugar de rellenar el hueco con tu propio conocimiento. Solo lectura.`,
      pt: (t) =>
        `${t}\n\nLeia este documento e depois responda à pergunta que eu fizer em seguida usando apenas o que ele realmente diz. Cite o trecho em que você se baseia. Se o documento não responder, diga isso em vez de preencher a lacuna com o seu próprio conhecimento. Somente leitura.`,
      vi: (t) =>
        `${t}\n\nHãy đọc tài liệu này, rồi trả lời câu hỏi tiếp theo của tôi chỉ dựa trên những gì tài liệu thực sự viết. Trích dẫn phần bạn dựa vào. Nếu tài liệu không trả lời được, hãy nói rõ như vậy thay vì lấp chỗ trống bằng kiến thức của riêng bạn. Chỉ đọc.`,
      fr: (t) =>
        `${t}\n\nLisez ce document, puis répondez à la question que je poserai ensuite en vous appuyant uniquement sur ce qu'il dit réellement. Citez le passage sur lequel vous vous appuyez. Si le document n'y répond pas, dites-le au lieu de combler le manque avec vos propres connaissances. Lecture seule.`,
      de: (t) =>
        `${t}\n\nLesen Sie dieses Dokument und beantworten Sie dann die Frage, die ich als Nächstes stelle, ausschließlich mit dem, was tatsächlich darin steht. Zitieren Sie die Stelle, auf die Sie sich stützen. Wenn das Dokument die Frage nicht beantwortet, sagen Sie das, statt die Lücke mit eigenem Wissen zu füllen. Nur lesend.`,
    },
  },
  {
    key: "doc-draft",
    label: {
      en: "Draft / expand this doc",
      "zh-CN": "起草或扩写这篇文档",
      "zh-TW": "起草或擴寫這篇文件",
      ja: "この文書を起草・加筆",
      ko: "이 문서 초안 작성·보강",
      es: "Redactar o ampliar este documento",
      pt: "Redigir ou ampliar este documento",
      vi: "Soạn thảo / mở rộng tài liệu này",
      fr: "Rédiger ou développer ce document",
      de: "Dieses Dokument entwerfen bzw. erweitern",
    },
    outcome: {
      en: "New or expanded content in the doc's existing structure and tone.",
      "zh-CN": "按原有结构和语气起草或扩写的新内容。",
      "zh-TW": "按原有結構和語氣起草或擴寫的新內容。",
      ja: "既存の構成と文体に沿って下書き・加筆された内容。",
      ko: "기존 구성과 어조를 살려 새로 쓰거나 늘린 내용.",
      es: "Contenido nuevo o ampliado, con la estructura y el tono que ya tiene.",
      pt: "Conteúdo novo ou ampliado, mantendo a estrutura e o tom atuais.",
      vi: "Nội dung mới hoặc mở rộng, giữ cấu trúc và giọng văn sẵn có.",
      fr: "Du contenu rédigé ou étoffé, dans la structure et le ton existants.",
      de: "Neuer oder erweiterter Inhalt in der bestehenden Struktur und im gewohnten Ton.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead the current content, then draft or expand it based on what I tell you next. Keep the existing structure and tone unless I ask otherwise.`,
      "zh-CN": (t) =>
        `${t}\n\n请先读当前内容，再根据我接下来的要求起草或扩写。除非我另有要求，保持现有的结构和语气。`,
      "zh-TW": (t) =>
        `${t}\n\n請先讀目前內容，再根據我接下來的要求起草或擴寫。除非我另有要求，保持現有的結構和語氣。`,
      ja: (t) =>
        `${t}\n\n現在の内容を読んだうえで、次に伝える要件に沿って起草・加筆してください。特に指示がなければ既存の構成とトーンを保ってください。`,
      ko: (t) =>
        `${t}\n\n현재 내용을 읽은 다음, 제가 이어서 알려 드리는 내용에 따라 초안을 쓰거나 내용을 보강해 주세요. 달리 요청하지 않는 한 기존 구조와 어조를 유지해 주세요.`,
      es: (t) =>
        `${t}\n\nLee el contenido actual y luego redáctalo o amplíalo según lo que te diga a continuación. Mantén la estructura y el tono existentes salvo que te pida otra cosa.`,
      pt: (t) =>
        `${t}\n\nLeia o conteúdo atual e depois redija ou amplie-o com base no que eu disser em seguida. Mantenha a estrutura e o tom existentes, a menos que eu peça outra coisa.`,
      vi: (t) =>
        `${t}\n\nHãy đọc nội dung hiện tại, rồi soạn thảo hoặc mở rộng nó dựa trên những gì tôi nói tiếp theo. Giữ nguyên cấu trúc và giọng văn hiện có trừ khi tôi yêu cầu khác.`,
      fr: (t) =>
        `${t}\n\nLisez le contenu actuel, puis rédigez-le ou développez-le d'après ce que je vous dirai ensuite. Conservez la structure et le ton existants sauf si je demande autre chose.`,
      de: (t) =>
        `${t}\n\nLesen Sie den aktuellen Inhalt und entwerfen oder erweitern Sie ihn dann anhand dessen, was ich Ihnen als Nächstes sage. Behalten Sie die vorhandene Struktur und den Ton bei, sofern ich nichts anderes verlange.`,
    },
  },
  {
    key: "doc-review",
    label: {
      en: "Review and suggest edits",
      "zh-CN": "审阅并提出修改建议",
      "zh-TW": "審閱並提出修改建議",
      ja: "レビューして修正案を出す",
      ko: "검토하고 수정안 제시",
      es: "Revisar y sugerir cambios",
      pt: "Revisar e sugerir alterações",
      vi: "Xem xét và đề xuất chỉnh sửa",
      fr: "Relire et suggérer des modifications",
      de: "Prüfen und Änderungen vorschlagen",
    },
    outcome: {
      en: "A list of suggested edits; nothing is rewritten until you choose.",
      "zh-CN": "一份修改建议清单，你选定前不会改写原文。",
      "zh-TW": "一份修改建議清單，你選定前不會改寫原文。",
      ja: "修正案の一覧。選ぶまで本文は書き換えられません。",
      ko: "수정 제안 목록. 고르기 전에는 본문을 고치지 않습니다.",
      es: "Una lista de cambios sugeridos; no se reescribe nada hasta que elijas.",
      pt: "Uma lista de sugestões de edição; nada é reescrito até você escolher.",
      vi: "Danh sách đề xuất chỉnh sửa; chưa viết lại gì cho đến khi bạn chọn.",
      fr: "Une liste de modifications suggérées ; rien n'est réécrit avant votre choix.",
      de: "Eine Liste mit Änderungsvorschlägen; nichts wird umgeschrieben, bevor Sie wählen.",
    },
    body: {
      en: (t) =>
        `${t}\n\nReview this doc for clarity, gaps, and anything factually shaky. Give me the suggested edits as a list first — don't rewrite it until I say which ones to apply.`,
      "zh-CN": (t) =>
        `${t}\n\n请从清晰度、缺漏、以及事实站不住脚的地方审阅这篇文档。先以列表形式给我修改建议——在我指定采纳哪些之前不要直接改写。`,
      "zh-TW": (t) =>
        `${t}\n\n請從清晰度、缺漏、以及事實站不住腳的地方審閱這篇文件。先以列表形式給我修改建議——在我指定採納哪些之前不要直接改寫。`,
      ja: (t) =>
        `${t}\n\nこの文書を明確さ・抜け漏れ・事実として怪しい点の観点でレビューしてください。まず修正案をリストで提示し、どれを適用するか私が指定するまで書き換えないでください。`,
      ko: (t) =>
        `${t}\n\n이 문서를 명확성, 빠진 내용, 사실 관계가 불확실한 부분 관점에서 검토해 주세요. 먼저 수정 제안을 목록으로 보여 주시고, 제가 어떤 것을 적용할지 말하기 전에는 문서를 고쳐 쓰지 마세요.`,
      es: (t) =>
        `${t}\n\nRevisa este documento en cuanto a claridad, lagunas y cualquier dato dudoso. Dame primero las ediciones sugeridas en una lista; no lo reescribas hasta que te diga cuáles aplicar.`,
      pt: (t) =>
        `${t}\n\nRevise este documento quanto a clareza, lacunas e qualquer coisa factualmente duvidosa. Me dê primeiro as edições sugeridas em uma lista — não reescreva até eu dizer quais aplicar.`,
      vi: (t) =>
        `${t}\n\nHãy xem xét tài liệu này về độ rõ ràng, những chỗ còn thiếu và bất cứ điều gì thiếu chắc chắn về mặt sự thật. Trước hết hãy đưa cho tôi các chỉnh sửa đề xuất dưới dạng danh sách — đừng viết lại cho đến khi tôi nói áp dụng mục nào.`,
      fr: (t) =>
        `${t}\n\nRelisez ce document en vérifiant la clarté, les lacunes et tout ce qui semble factuellement fragile. Donnez-moi d'abord les modifications suggérées sous forme de liste — ne le réécrivez pas tant que je n'ai pas dit lesquelles appliquer.`,
      de: (t) =>
        `${t}\n\nPrüfen Sie dieses Dokument auf Klarheit, Lücken und alles, was sachlich wackelig ist. Geben Sie mir die vorgeschlagenen Änderungen zuerst als Liste – schreiben Sie nichts um, bevor ich sage, welche Sie anwenden sollen.`,
    },
  },
];

const DRIVE_SCENARIOS: PromptDef[] = [
  {
    key: "drive-find",
    intent: "read-only",
    label: {
      en: "Find something in these files",
      "zh-CN": "在这些文件里找东西",
      "zh-TW": "在這些檔案裡找東西",
      ja: "ファイルの中から探す",
      ko: "파일에서 찾기",
      es: "Buscar algo en estos archivos",
      pt: "Encontrar algo nestes arquivos",
      vi: "Tìm thứ gì đó trong các tệp này",
      fr: "Chercher quelque chose dans ces fichiers",
      de: "Etwas in diesen Dateien finden",
    },
    outcome: {
      en: "Which file has it and where, with a quote so you can check it.",
      "zh-CN": "告诉你在哪个文件、哪个位置，并引用原文方便核对。",
      "zh-TW": "告訴你在哪個檔案、哪個位置，並引用原文方便核對。",
      ja: "どのファイルのどこにあるかと、確認用の引用。",
      ko: "어느 파일의 어디에 있는지와 확인할 수 있는 인용.",
      es: "En qué archivo está y dónde, con una cita para que lo compruebes.",
      pt: "Em qual arquivo está e onde, com um trecho para você conferir.",
      vi: "Nó nằm ở tệp nào, chỗ nào, kèm trích dẫn để bạn kiểm tra.",
      fr: "Le fichier et l'endroit où ça se trouve, avec une citation pour vérifier.",
      de: "In welcher Datei und wo es steht, mit Zitat zum Nachprüfen.",
    },
    body: {
      en: (t) =>
        `${t}\n\nI'll tell you what I'm looking for. Search these files and tell me which file it is in and where, quoting enough of it that I can tell you found the right thing. If it is in several places, list them all rather than picking one. Read-only.`,
      "zh-CN": (t) =>
        `${t}\n\n我接下来告诉你我要找什么。请在这些文件里检索，告诉我它在哪个文件、哪个位置，并引用足够的原文让我能判断你找对了。如果多处都有，请全部列出，不要只挑一个。只读，不要改动。`,
      "zh-TW": (t) =>
        `${t}\n\n我接下來告訴你我要找什麼。請在這些檔案裡檢索，告訴我它在哪個檔案、哪個位置，並引用足夠的原文讓我能判斷你找對了。如果多處都有，請全部列出，不要只挑一個。唯讀，不要改動。`,
      ja: (t) =>
        `${t}\n\n次に探しているものを伝えます。これらのファイルを検索し、どのファイルのどこにあるかを、正しいものを見つけたと私が判断できるだけの原文を引用して教えてください。複数箇所にあるなら、ひとつ選ばず全部挙げてください。読み取り専用です。`,
      ko: (t) =>
        `${t}\n\n제가 찾는 것을 알려 드릴게요. 이 파일들을 검색해서 어느 파일의 어디에 있는지 알려 주세요. 제대로 찾았는지 제가 판단할 수 있도록 원문을 충분히 인용해 주세요. 여러 곳에 있으면 하나만 고르지 말고 모두 나열해 주세요. 읽기 전용입니다.`,
      es: (t) =>
        `${t}\n\nTe diré lo que busco. Busca en estos archivos y dime en qué archivo está y en qué parte, citando lo suficiente para que yo pueda comprobar que encontraste lo correcto. Si está en varios sitios, enuméralos todos en lugar de elegir uno. Solo lectura.`,
      pt: (t) =>
        `${t}\n\nVou dizer o que estou procurando. Pesquise nestes arquivos e me diga em qual arquivo está e onde, citando o suficiente para eu perceber que você achou a coisa certa. Se estiver em vários lugares, liste todos em vez de escolher um. Somente leitura.`,
      vi: (t) =>
        `${t}\n\nTôi sẽ cho bạn biết tôi đang tìm gì. Hãy tìm trong các tệp này và cho tôi biết nó nằm ở tệp nào, ở đâu, trích dẫn đủ để tôi biết bạn đã tìm đúng. Nếu nó xuất hiện ở nhiều chỗ, hãy liệt kê tất cả thay vì chọn một. Chỉ đọc.`,
      fr: (t) =>
        `${t}\n\nJe vais vous dire ce que je cherche. Parcourez ces fichiers et indiquez-moi dans quel fichier et à quel endroit cela se trouve, en citant assez de texte pour que je puisse constater que vous avez trouvé le bon élément. Si cela figure à plusieurs endroits, listez-les tous au lieu d'en choisir un. Lecture seule.`,
      de: (t) =>
        `${t}\n\nIch sage Ihnen, wonach ich suche. Durchsuchen Sie diese Dateien und sagen Sie mir, in welcher Datei und an welcher Stelle es steht, und zitieren Sie genug davon, damit ich erkennen kann, dass Sie das Richtige gefunden haben. Wenn es an mehreren Stellen steht, listen Sie alle auf, statt eine auszuwählen. Nur lesend.`,
    },
  },
  {
    key: "drive-organize",
    label: {
      en: "Organize these files",
      "zh-CN": "整理这些文件",
      "zh-TW": "整理這些檔案",
      ja: "ファイルを整理",
      ko: "파일 정리",
      es: "Organizar estos archivos",
      pt: "Organizar estes arquivos",
      vi: "Sắp xếp các tệp này",
      fr: "Organiser ces fichiers",
      de: "Diese Dateien ordnen",
    },
    outcome: {
      en: "A cleaner naming and grouping plan; nothing moves until you approve.",
      "zh-CN": "一份更清晰的命名和分组方案，你确认前不会移动任何文件。",
      "zh-TW": "一份更清楚的命名和分組方案，你確認前不會移動任何檔案。",
      ja: "命名とグループ分けの整理案。承認するまで何も動かしません。",
      ko: "더 깔끔한 이름·분류 계획. 승인하기 전에는 아무것도 옮기지 않습니다.",
      es: "Un plan más limpio de nombres y grupos; nada se mueve hasta que lo apruebes.",
      pt: "Um plano mais limpo de nomes e grupos; nada é movido até você aprovar.",
      vi: "Phương án đặt tên và nhóm gọn hơn; không di chuyển gì cho đến khi bạn duyệt.",
      fr: "Un plan de nommage et de classement plus clair ; rien ne bouge sans votre accord.",
      de: "Ein klarerer Plan für Namen und Gruppen; nichts wird verschoben, bevor Sie zustimmen.",
    },
    body: {
      en: (t) =>
        `${t}\n\nList what's in here, then propose a cleaner structure — naming and grouping. Show me the plan before moving or renaming anything.`,
      "zh-CN": (t) =>
        `${t}\n\n请列出里面有什么，然后提出更清晰的组织方式——命名和分组。在移动或重命名任何东西之前，先把方案给我看。`,
      "zh-TW": (t) =>
        `${t}\n\n請列出裡面有什麼，然後提出更清晰的組織方式——命名和分組。在移動或重新命名任何東西之前，先把方案給我看。`,
      ja: (t) =>
        `${t}\n\n中身を一覧にしたうえで、より整理された構成（命名とグループ分け）を提案してください。移動や名前変更を行う前に必ず計画を見せてください。`,
      ko: (t) =>
        `${t}\n\n여기에 무엇이 있는지 목록으로 정리한 다음, 이름 짓기와 그룹 나누기를 포함한 더 깔끔한 구조를 제안해 주세요. 무언가를 옮기거나 이름을 바꾸기 전에 반드시 계획을 먼저 보여 주세요.`,
      es: (t) =>
        `${t}\n\nEnumera lo que hay aquí y propón una estructura más limpia, con nombres y agrupaciones. Enséñame el plan antes de mover o renombrar nada.`,
      pt: (t) =>
        `${t}\n\nListe o que há aqui e proponha uma estrutura mais limpa, com nomes e agrupamentos. Mostre o plano antes de mover ou renomear qualquer coisa.`,
      vi: (t) =>
        `${t}\n\nHãy liệt kê những gì có ở đây, rồi đề xuất một cấu trúc gọn gàng hơn — cách đặt tên và nhóm. Cho tôi xem kế hoạch trước khi di chuyển hoặc đổi tên bất cứ thứ gì.`,
      fr: (t) =>
        `${t}\n\nListez ce qui se trouve ici, puis proposez une structure plus claire — nommage et regroupement. Montrez-moi le plan avant de déplacer ou de renommer quoi que ce soit.`,
      de: (t) =>
        `${t}\n\nListen Sie auf, was sich hier befindet, und schlagen Sie dann eine übersichtlichere Struktur vor – Benennung und Gruppierung. Zeigen Sie mir den Plan, bevor Sie etwas verschieben oder umbenennen.`,
    },
  },
  {
    key: "drive-summarize",
    intent: "read-only",
    label: {
      en: "Summarize the contents",
      "zh-CN": "总结文件内容",
      "zh-TW": "總結檔案內容",
      ja: "内容を要約",
      ko: "내용 요약",
      es: "Resumir el contenido",
      pt: "Resumir o conteúdo",
      vi: "Tóm tắt nội dung",
      fr: "Résumer le contenu",
      de: "Den Inhalt zusammenfassen",
    },
    outcome: {
      en: "What each file is for, plus anything outdated or redundant.",
      "zh-CN": "每个文件是做什么的，以及哪些过时或多余。",
      "zh-TW": "每個檔案是做什麼的，以及哪些過時或多餘。",
      ja: "各ファイルの用途と、古いものや重複しているもの。",
      ko: "각 파일의 용도와 오래되었거나 중복된 파일.",
      es: "Para qué sirve cada archivo y cuáles están desactualizados o sobran.",
      pt: "Para que serve cada arquivo e o que está desatualizado ou sobrando.",
      vi: "Mỗi tệp dùng để làm gì, và tệp nào đã cũ hoặc thừa.",
      fr: "À quoi sert chaque fichier, et ce qui est obsolète ou redondant.",
      de: "Wofür jede Datei da ist und was veraltet oder doppelt ist.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead through the files and tell me what's in here — what each one is for, and anything outdated or redundant. Read-only.`,
      "zh-CN": (t) =>
        `${t}\n\n请通读这些文件，告诉我里面都有什么——每个文件是做什么的，以及哪些已经过时或冗余。只读，不要改动。`,
      "zh-TW": (t) =>
        `${t}\n\n請通讀這些檔案，告訴我裡面都有什麼——每個檔案是做什麼的，以及哪些已經過時或冗餘。唯讀，不要改動。`,
      ja: (t) =>
        `${t}\n\nファイルを一通り読んで、何が入っているか教えてください——各ファイルの用途、そして古くなっている/重複しているもの。読み取り専用です。`,
      ko: (t) =>
        `${t}\n\n파일을 훑어보고 무엇이 들어 있는지 알려 주세요. 각 파일의 용도와 오래되었거나 중복된 것이 있는지도 함께 알려 주세요. 읽기 전용입니다.`,
      es: (t) =>
        `${t}\n\nLee los archivos y cuéntame qué hay aquí: para qué sirve cada uno y qué está obsoleto o es redundante. Solo lectura.`,
      pt: (t) =>
        `${t}\n\nLeia os arquivos e me diga o que há aqui — para que serve cada um e o que está desatualizado ou redundante. Somente leitura.`,
      vi: (t) =>
        `${t}\n\nHãy đọc qua các tệp và cho tôi biết có gì ở đây — mỗi tệp dùng để làm gì, và tệp nào đã lỗi thời hoặc thừa. Chỉ đọc.`,
      fr: (t) =>
        `${t}\n\nParcourez les fichiers et dites-moi ce qu'ils contiennent — à quoi sert chacun, et ce qui est obsolète ou redondant. Lecture seule.`,
      de: (t) =>
        `${t}\n\nLesen Sie die Dateien durch und sagen Sie mir, was hier drin ist – wofür jede Datei gedacht ist und was veraltet oder überflüssig ist. Nur lesend.`,
    },
  },
];

/**
 * A Skill node is a CAPABILITY, and the thing people do with a capability is use
 * it. This list opened with "Improve this skill" and had nothing else — every
 * prompt on offer treated the reader as the skill's maintainer, when almost
 * everyone opening one is a person who wants it to do its job for them. Running
 * it comes first now; improving it is still here, third, for the author.
 */
const SKILL_SCENARIOS: PromptDef[] = [
  {
    key: "skill-run",
    label: {
      en: "Use this skill",
      "zh-CN": "调用这个技能",
      "zh-TW": "呼叫這個 Skill",
      ja: "この Skill を実行",
      ko: "이 스킬 사용하기",
      es: "Usar esta skill",
      pt: "Usar esta skill",
      vi: "Dùng kỹ năng này",
      fr: "Utiliser cette compétence",
      de: "Diesen Skill verwenden",
    },
    outcome: {
      en: "Your task done the way this Skill says, or a note on what it can't do here.",
      "zh-CN": "按这个技能的流程完成你的任务，做不到的会说明。",
      "zh-TW": "按這個 Skill 的流程完成你的任務，做不到的會說明。",
      ja: "この Skill の手順どおりにタスクを実行。できない点は伝えます。",
      ko: "이 스킬의 방식대로 작업을 해내고, 여기서 안 되는 부분은 알려 줍니다.",
      es: "Tu tarea hecha como indica esta skill, o un aviso de lo que no se puede hacer aquí.",
      pt: "Sua tarefa feita do jeito que esta skill pede, ou um aviso do que não dá aqui.",
      vi: "Việc của bạn được làm theo đúng kỹ năng này, hoặc báo lại phần không làm được.",
      fr: "Votre tâche réalisée selon cette compétence, ou ce qui n'est pas faisable ici.",
      de: "Ihre Aufgabe nach diesem Skill erledigt, oder ein Hinweis, was hier nicht geht.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead this skill's \`SKILL.md\` and any reference files it points at, then follow its workflow to do what I describe next. Follow the skill's own rules over your usual habits, and tell me if it says something you cannot do here.`,
      "zh-CN": (t) =>
        `${t}\n\n请读这个 skill 的 \`SKILL.md\` 以及它引用的参考文件，然后按它写的流程完成我接下来描述的任务。以这个 skill 自己的规则为准，不要用你平时的习惯覆盖它；如果它要求的事情你在这里做不到，直接告诉我。`,
      "zh-TW": (t) =>
        `${t}\n\n請讀這個 skill 的 \`SKILL.md\` 以及它引用的參考檔案，然後按它寫的流程完成我接下來描述的任務。以這個 skill 自己的規則為準，不要用你平時的習慣覆蓋它；如果它要求的事情你在這裡做不到，直接告訴我。`,
      ja: (t) =>
        `${t}\n\nこの skill の \`SKILL.md\` と参照ファイルを読み、そのワークフローに従って次に説明する作業を行ってください。あなたの通常のやり方より skill 自身のルールを優先し、ここでは実行できないことが書かれていれば教えてください。`,
      ko: (t) =>
        `${t}\n\n이 스킬의 \`SKILL.md\`와 그것이 가리키는 참고 파일을 읽은 다음, 그 워크플로에 따라 제가 이어서 설명하는 작업을 해 주세요. 평소 습관보다 스킬 자체의 규칙을 우선하고, 여기서 할 수 없는 일이 적혀 있으면 알려 주세요.`,
      es: (t) =>
        `${t}\n\nLee el \`SKILL.md\` de esta skill y los archivos de referencia a los que apunte, y luego sigue su flujo de trabajo para hacer lo que te describa a continuación. Da prioridad a las reglas propias de la skill sobre tus hábitos de siempre y dime si indica algo que aquí no puedes hacer.`,
      pt: (t) =>
        `${t}\n\nLeia o \`SKILL.md\` desta skill e os arquivos de referência para os quais ele aponta, depois siga o fluxo de trabalho dela para fazer o que eu descrever em seguida. Priorize as regras da própria skill em vez dos seus hábitos de sempre e me avise se ela disser algo que você não pode fazer aqui.`,
      vi: (t) =>
        `${t}\n\nHãy đọc \`SKILL.md\` của kỹ năng này và mọi tệp tham chiếu mà nó trỏ tới, rồi làm theo quy trình của nó để thực hiện việc tôi mô tả tiếp theo. Hãy ưu tiên quy tắc riêng của kỹ năng hơn thói quen thường ngày của bạn, và cho tôi biết nếu nó yêu cầu điều gì mà bạn không làm được ở đây.`,
      fr: (t) =>
        `${t}\n\nLisez le \`SKILL.md\` de cette compétence et les fichiers de référence vers lesquels il pointe, puis suivez son workflow pour faire ce que je décrirai ensuite. Faites passer les règles propres à la compétence avant vos habitudes, et dites-moi si elle demande quelque chose que vous ne pouvez pas faire ici.`,
      de: (t) =>
        `${t}\n\nLesen Sie die \`SKILL.md\` dieses Skills und alle Referenzdateien, auf die sie verweist, und folgen Sie dann seinem Workflow, um das zu erledigen, was ich als Nächstes beschreibe. Stellen Sie die eigenen Regeln des Skills über Ihre üblichen Gewohnheiten und sagen Sie mir, wenn dort etwas steht, das Sie hier nicht tun können.`,
    },
  },
  {
    key: "skill-explain",
    intent: "read-only",
    label: {
      en: "What can this do for me?",
      "zh-CN": "这个技能能帮我做什么？",
      "zh-TW": "這個 Skill 能幫我做什麼？",
      ja: "これで何ができる？",
      ko: "이걸로 무엇을 할 수 있나요?",
      es: "¿Qué puede hacer por mí?",
      pt: "O que isto pode fazer por mim?",
      vi: "Kỹ năng này giúp được gì cho tôi?",
      fr: "Que peut-elle faire pour moi ?",
      de: "Was kann er für mich tun?",
    },
    outcome: {
      en: "A plain explanation of what it does, when to use it and what it needs from you.",
      "zh-CN": "用大白话讲清它能做什么、什么时候用、需要你提供什么。",
      "zh-TW": "用白話講清它能做什麼、什麼時候用、需要你提供什麼。",
      ja: "何ができるか、いつ使うか、何が必要かのわかりやすい説明。",
      ko: "무엇을 하는지, 언제 쓰는지, 무엇이 필요한지에 대한 쉬운 설명.",
      es: "Una explicación sencilla de qué hace, cuándo usarla y qué necesita de ti.",
      pt: "Uma explicação simples do que faz, quando usar e o que precisa de você.",
      vi: "Giải thích dễ hiểu: nó làm gì, khi nào dùng và cần gì từ bạn.",
      fr: "Une explication simple : ce qu'elle fait, quand l'utiliser, ce qu'il lui faut.",
      de: "Eine einfache Erklärung: was er tut, wann er passt und was er von Ihnen braucht.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead this skill and tell me in plain language what it does, when I should reach for it, and what it needs from me before it can run — credentials, data, a decision. Read-only; don't run it or change it yet.`,
      "zh-CN": (t) =>
        `${t}\n\n请读这个 skill，用大白话告诉我：它是干什么的、什么时候该用它、以及在它能跑起来之前需要我先准备什么（凭据、数据、还是某个决定）。只读——先别执行它，也别改它。`,
      "zh-TW": (t) =>
        `${t}\n\n請讀這個 skill，用白話告訴我：它是做什麼的、什麼時候該用它、以及在它能跑起來之前需要我先準備什麼（憑證、資料、還是某個決定）。唯讀——先別執行它，也別改它。`,
      ja: (t) =>
        `${t}\n\nこの skill を読んで、平易な言葉で教えてください：何をするものか、どんなときに使うべきか、動かす前に私が用意すべきもの（認証情報・データ・判断）は何か。読み取り専用——まだ実行も変更もしないでください。`,
      ko: (t) =>
        `${t}\n\n이 스킬을 읽고, 어떤 일을 하는지, 언제 쓰면 좋은지, 실행하기 전에 제가 준비해야 할 것(자격 증명, 데이터, 결정 사항)이 무엇인지 쉬운 말로 알려 주세요. 읽기 전용이므로 아직 실행하거나 수정하지 마세요.`,
      es: (t) =>
        `${t}\n\nLee esta skill y cuéntame con palabras sencillas qué hace, cuándo debería recurrir a ella y qué necesita de mí antes de poder ejecutarse: credenciales, datos, una decisión. Solo lectura; todavía no la ejecutes ni la cambies.`,
      pt: (t) =>
        `${t}\n\nLeia esta skill e me diga em linguagem simples o que ela faz, quando devo recorrer a ela e o que ela precisa de mim antes de poder rodar — credenciais, dados, uma decisão. Somente leitura; ainda não a execute nem a altere.`,
      vi: (t) =>
        `${t}\n\nHãy đọc kỹ năng này và cho tôi biết bằng lời dễ hiểu: nó làm gì, khi nào tôi nên dùng và nó cần gì từ tôi trước khi chạy được — thông tin xác thực, dữ liệu hay một quyết định. Chỉ đọc; chưa chạy hay sửa nó vội.`,
      fr: (t) =>
        `${t}\n\nLisez cette compétence et expliquez-moi en langage simple ce qu'elle fait, quand je devrais y recourir et ce dont elle a besoin de ma part avant de pouvoir s'exécuter — identifiants, données, une décision. Lecture seule ; ne l'exécutez pas et ne la modifiez pas pour l'instant.`,
      de: (t) =>
        `${t}\n\nLesen Sie diesen Skill und erklären Sie mir in einfachen Worten, was er tut, wann ich ihn einsetzen sollte und was er von mir braucht, bevor er laufen kann – Zugangsdaten, Daten, eine Entscheidung. Nur lesend; führen Sie ihn noch nicht aus und ändern Sie ihn nicht.`,
    },
  },
  {
    key: "skill-improve",
    label: {
      en: "Improve this skill",
      "zh-CN": "改进这个技能",
      "zh-TW": "改進這個 Skill",
      ja: "この Skill を改善",
      ko: "이 스킬 개선하기",
      es: "Mejorar esta skill",
      pt: "Melhorar esta skill",
      vi: "Cải thiện kỹ năng này",
      fr: "Améliorer cette compétence",
      de: "Diesen Skill verbessern",
    },
    outcome: {
      en: "The unclear spots in its instructions, with fixes to approve before any edit.",
      "zh-CN": "指出说明里含糊的地方并给出修改建议，你确认后才改。",
      "zh-TW": "指出說明裡含糊的地方並給出修改建議，你確認後才改。",
      ja: "指示のあいまいな点と修正案。承認するまで編集しません。",
      ko: "지침의 모호한 부분과 수정안. 승인하기 전에는 고치지 않습니다.",
      es: "Los puntos confusos de sus instrucciones, con arreglos que apruebas antes.",
      pt: "Os pontos confusos das instruções, com correções para você aprovar antes.",
      vi: "Những chỗ chưa rõ trong hướng dẫn, kèm đề xuất sửa để bạn duyệt trước.",
      fr: "Les passages ambigus des instructions, avec des corrections à approuver d'abord.",
      de: "Die unklaren Stellen der Anleitung, mit Korrekturen zur Freigabe vorab.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead this skill's files and tell me where the instructions are ambiguous, missing, or likely to be misread by an agent. Propose concrete edits before changing anything.`,
      "zh-CN": (t) =>
        `${t}\n\n请读这个 skill 的文件，告诉我哪些指令含糊、缺失、或容易被 agent 误读。先提出具体修改建议，再动手改。`,
      "zh-TW": (t) =>
        `${t}\n\n請讀這個 skill 的檔案，告訴我哪些指令含糊、缺失、或容易被 agent 誤讀。先提出具體修改建議，再動手改。`,
      ja: (t) =>
        `${t}\n\nこの skill のファイルを読み、指示が曖昧・不足・エージェントに誤読されやすい箇所を指摘してください。変更する前に具体的な修正案を提示してください。`,
      ko: (t) =>
        `${t}\n\n이 스킬의 파일을 읽고, 지침이 모호하거나 빠져 있거나 에이전트가 잘못 읽기 쉬운 부분을 알려 주세요. 무언가를 바꾸기 전에 구체적인 수정안을 먼저 제안해 주세요.`,
      es: (t) =>
        `${t}\n\nLee los archivos de esta skill y dime dónde las instrucciones son ambiguas, faltan o un agente podría malinterpretarlas. Propón cambios concretos antes de modificar nada.`,
      pt: (t) =>
        `${t}\n\nLeia os arquivos desta skill e me diga onde as instruções são ambíguas, estão faltando ou podem ser mal interpretadas por um agente. Proponha alterações concretas antes de mudar qualquer coisa.`,
      vi: (t) =>
        `${t}\n\nHãy đọc các tệp của kỹ năng này và chỉ ra chỗ nào hướng dẫn còn mơ hồ, thiếu hoặc dễ bị tác nhân AI hiểu sai. Hãy đề xuất các chỉnh sửa cụ thể trước khi thay đổi bất cứ thứ gì.`,
      fr: (t) =>
        `${t}\n\nLisez les fichiers de cette compétence et dites-moi où les instructions sont ambiguës, manquantes ou risquent d'être mal comprises par un agent. Proposez des modifications concrètes avant de changer quoi que ce soit.`,
      de: (t) =>
        `${t}\n\nLesen Sie die Dateien dieses Skills und sagen Sie mir, wo die Anweisungen mehrdeutig sind, fehlen oder von einem Agent leicht falsch verstanden werden könnten. Schlagen Sie konkrete Änderungen vor, bevor Sie etwas ändern.`,
    },
  },
  {
    // People opening a Skill see its README.html first (the Overview tab); a skill
    // without one opens on this prompt list. This is the one-click way to give an
    // existing skill that page, or to bring a stale one back in line with SKILL.md.
    key: "skill-overview-page",
    label: {
      en: "Make its overview page",
      "zh-CN": "生成介绍页",
      "zh-TW": "產生介紹頁",
      ja: "紹介ページを作る",
      ko: "소개 페이지 만들기",
      es: "Crear su página de presentación",
      pt: "Criar a página de apresentação",
      vi: "Tạo trang giới thiệu",
      fr: "Créer sa page de présentation",
      de: "Übersichtsseite erstellen",
    },
    outcome: {
      en: "A visual README.html that shows people what it does, with a flowchart and who does what.",
      "zh-CN": "一页可视化的 README.html，用流程图和泳道图讲清它做什么、谁做哪一步。",
      "zh-TW": "一頁視覺化的 README.html，用流程圖和泳道圖講清它做什麼、誰做哪一步。",
      ja: "フローチャートと役割分担図で、何をするかを人に伝える README.html。",
      ko: "순서도와 역할 분담도로 무엇을 하는지 보여 주는 README.html.",
      es: "Un README.html visual que muestra qué hace, con un diagrama de flujo y quién hace qué.",
      pt: "Um README.html visual que mostra o que faz, com fluxograma e quem faz o quê.",
      vi: "Một README.html trực quan cho thấy nó làm gì, kèm lưu đồ và ai làm bước nào.",
      fr: "Un README.html visuel qui montre ce qu'elle fait, avec un logigramme et qui fait quoi.",
      de: "Eine visuelle README.html mit Ablaufdiagramm und Zuständigkeiten, was der Skill tut.",
    },
    body: {
      en: (t) =>
        `${t}\n\nGive this skill its overview page: the \`README.html\` at the skill's root that people see first. First read the ${AGENT_BRAND.displayName} guide \`skill-readme\` (\`busabase_guide\` over MCP, or \`${AGENT_BRAND.cliPackage} guide skill-readme\`) and follow it. Then read this skill's \`SKILL.md\` and references, pick the diagrams that fit how it works, and write the page in the language this skill is written in. If a \`README.html\` already exists, bring it in line with \`SKILL.md\` rather than starting over. Do not change \`SKILL.md\`. When it is saved, read it back and give me the skill's link.`,
      "zh-CN": (t) =>
        `${t}\n\n请给这个 skill 做一页介绍页：skill 根目录下的 \`README.html\`，也就是大家打开它时第一眼看到的页面。先读 ${AGENT_BRAND.displayName} 的 \`skill-readme\` 指南（MCP 用 \`busabase_guide\`，或运行 \`${AGENT_BRAND.cliPackage} guide skill-readme\`）并照它做。然后读这个 skill 的 \`SKILL.md\` 和参考文件，挑适合它工作方式的图，用这个 skill 本身的语言来写。如果已经有 \`README.html\`，就按 \`SKILL.md\` 把它改准，不要推倒重来。不要改 \`SKILL.md\`。保存后读回确认，再把这个 skill 的链接给我。`,
      "zh-TW": (t) =>
        `${t}\n\n請給這個 skill 做一頁介紹頁：skill 根目錄下的 \`README.html\`，也就是大家打開它時第一眼看到的頁面。先讀 ${AGENT_BRAND.displayName} 的 \`skill-readme\` 指南（MCP 用 \`busabase_guide\`，或執行 \`${AGENT_BRAND.cliPackage} guide skill-readme\`）並照它做。然後讀這個 skill 的 \`SKILL.md\` 和參考檔案，挑適合它工作方式的圖，用這個 skill 本身的語言來寫。如果已經有 \`README.html\`，就按 \`SKILL.md\` 把它改準，不要推倒重來。不要改 \`SKILL.md\`。儲存後讀回確認，再把這個 skill 的連結給我。`,
      ja: (t) =>
        `${t}\n\nこの skill に紹介ページを作ってください。skill のルートにある \`README.html\` で、人が最初に目にするページです。まず ${AGENT_BRAND.displayName} のガイド \`skill-readme\`（MCP では \`busabase_guide\`、または \`${AGENT_BRAND.cliPackage} guide skill-readme\`）を読み、それに従ってください。次にこの skill の \`SKILL.md\` と参照ファイルを読み、動き方に合う図を選び、この skill と同じ言語で書いてください。\`README.html\` がすでにあれば、作り直さずに \`SKILL.md\` に合わせて直してください。\`SKILL.md\` は変更しないでください。保存したら読み返して確認し、skill のリンクを教えてください。`,
      ko: (t) =>
        `${t}\n\n이 스킬에 소개 페이지를 만들어 주세요. 스킬 루트의 \`README.html\`로, 사람들이 처음 보게 되는 페이지입니다. 먼저 ${AGENT_BRAND.displayName} 가이드 \`skill-readme\`(MCP에서는 \`busabase_guide\`, 또는 \`${AGENT_BRAND.cliPackage} guide skill-readme\`)를 읽고 그대로 따라 주세요. 그다음 이 스킬의 \`SKILL.md\`와 참고 파일을 읽고, 작동 방식에 맞는 도식을 골라, 이 스킬과 같은 언어로 작성해 주세요. \`README.html\`이 이미 있으면 새로 만들지 말고 \`SKILL.md\`에 맞게 고쳐 주세요. \`SKILL.md\`는 바꾸지 마세요. 저장한 뒤 다시 읽어 확인하고 스킬 링크를 알려 주세요.`,
      es: (t) =>
        `${t}\n\nCrea la página de presentación de esta skill: el \`README.html\` en la raíz de la skill, lo primero que ve la gente. Primero lee la guía de ${AGENT_BRAND.displayName} \`skill-readme\` (\`busabase_guide\` por MCP, o \`${AGENT_BRAND.cliPackage} guide skill-readme\`) y síguela. Después lee el \`SKILL.md\` de esta skill y sus referencias, elige los diagramas que encajan con cómo funciona y escribe la página en el idioma de la skill. Si ya existe un \`README.html\`, ajústalo a \`SKILL.md\` en lugar de empezar de cero. No cambies \`SKILL.md\`. Cuando esté guardado, vuelve a leerlo y dame el enlace de la skill.`,
      pt: (t) =>
        `${t}\n\nCrie a página de apresentação desta skill: o \`README.html\` na raiz da skill, a primeira coisa que as pessoas veem. Primeiro leia o guia do ${AGENT_BRAND.displayName} \`skill-readme\` (\`busabase_guide\` via MCP, ou \`${AGENT_BRAND.cliPackage} guide skill-readme\`) e siga-o. Depois leia o \`SKILL.md\` desta skill e as referências, escolha os diagramas que combinam com o jeito como ela funciona e escreva a página no idioma da skill. Se já existir um \`README.html\`, ajuste-o ao \`SKILL.md\` em vez de começar do zero. Não altere o \`SKILL.md\`. Quando salvar, leia de volta e me passe o link da skill.`,
      vi: (t) =>
        `${t}\n\nHãy tạo trang giới thiệu cho kỹ năng này: tệp \`README.html\` ở thư mục gốc của kỹ năng, trang mọi người thấy đầu tiên. Trước hết hãy đọc hướng dẫn ${AGENT_BRAND.displayName} \`skill-readme\` (\`busabase_guide\` qua MCP, hoặc \`${AGENT_BRAND.cliPackage} guide skill-readme\`) và làm theo. Sau đó đọc \`SKILL.md\` và các tệp tham chiếu của kỹ năng, chọn sơ đồ hợp với cách nó hoạt động và viết trang bằng ngôn ngữ của kỹ năng. Nếu đã có \`README.html\`, hãy chỉnh cho khớp với \`SKILL.md\` thay vì làm lại từ đầu. Không sửa \`SKILL.md\`. Khi đã lưu, hãy đọc lại để kiểm tra và gửi tôi liên kết của kỹ năng.`,
      fr: (t) =>
        `${t}\n\nCréez la page de présentation de cette compétence : le \`README.html\` à la racine de la compétence, la première chose que les gens voient. Lisez d'abord le guide ${AGENT_BRAND.displayName} \`skill-readme\` (\`busabase_guide\` via MCP, ou \`${AGENT_BRAND.cliPackage} guide skill-readme\`) et suivez-le. Lisez ensuite le \`SKILL.md\` de la compétence et ses références, choisissez les schémas qui correspondent à son fonctionnement et rédigez la page dans la langue de la compétence. Si un \`README.html\` existe déjà, alignez-le sur \`SKILL.md\` au lieu de repartir de zéro. Ne modifiez pas \`SKILL.md\`. Une fois enregistré, relisez-le et donnez-moi le lien de la compétence.`,
      de: (t) =>
        `${t}\n\nErstellen Sie die Übersichtsseite dieses Skills: die \`README.html\` im Stammverzeichnis des Skills, das Erste, was Menschen sehen. Lesen Sie zuerst den ${AGENT_BRAND.displayName}-Leitfaden \`skill-readme\` (\`busabase_guide\` über MCP, oder \`${AGENT_BRAND.cliPackage} guide skill-readme\`) und folgen Sie ihm. Lesen Sie dann die \`SKILL.md\` des Skills und seine Referenzen, wählen Sie die Diagramme, die zu seiner Arbeitsweise passen, und schreiben Sie die Seite in der Sprache des Skills. Gibt es schon eine \`README.html\`, bringen Sie sie mit der \`SKILL.md\` in Einklang, statt neu anzufangen. Ändern Sie die \`SKILL.md\` nicht. Lesen Sie die Datei nach dem Speichern zurück und geben Sie mir den Link zum Skill.`,
    },
  },
];

const AIRAPP_SCENARIOS: PromptDef[] = [
  {
    key: "airapp-explain",
    intent: "read-only",
    label: {
      en: "What does this app do?",
      "zh-CN": "这个应用是干什么的？",
      "zh-TW": "這個應用是做什麼的？",
      ja: "このアプリは何をする？",
      ko: "이 앱은 무엇을 하나요?",
      es: "¿Qué hace esta app?",
      pt: "O que este app faz?",
      vi: "Ứng dụng này làm gì?",
      fr: "Que fait cette application ?",
      de: "Was macht diese App?",
    },
    outcome: {
      en: "What the app is for, who uses it and which data it shows or writes.",
      "zh-CN": "这个应用是做什么的、给谁用、读写哪些数据。",
      "zh-TW": "這個應用是做什麼的、給誰用、讀寫哪些資料。",
      ja: "アプリの目的、利用者、表示・書き込みするデータ。",
      ko: "앱의 용도, 사용 대상, 보여 주거나 기록하는 데이터.",
      es: "Para qué sirve la app, quién la usa y qué datos muestra o escribe.",
      pt: "Para que serve o app, quem usa e quais dados ele mostra ou grava.",
      vi: "Ứng dụng dùng để làm gì, cho ai và hiển thị hay ghi dữ liệu nào.",
      fr: "À quoi sert l'application, pour qui, et quelles données elle affiche ou écrit.",
      de: "Wofür die App da ist, wer sie nutzt und welche Daten sie zeigt oder schreibt.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead the app's source and the tables it reads, then tell me what it is for, who it is for, and which data it shows or writes. I want to understand it before I change it. Read-only.`,
      "zh-CN": (t) =>
        `${t}\n\n请读这个应用的代码，以及它读取的那些表，然后告诉我：它是干什么的、给谁用的、展示和写入的分别是哪些数据。我想先看懂它，再谈改它。只读，不要改动。`,
      "zh-TW": (t) =>
        `${t}\n\n請讀這個應用的程式碼，以及它讀取的那些表，然後告訴我：它是做什麼的、給誰用的、展示和寫入的分別是哪些資料。我想先看懂它，再談改它。唯讀，不要改動。`,
      ja: (t) =>
        `${t}\n\nこのアプリのコードと、それが読んでいるテーブルを読んだうえで、何のためのアプリか、誰向けか、どのデータを表示・書き込みするかを教えてください。変更する前にまず理解したいです。読み取り専用です。`,
      ko: (t) =>
        `${t}\n\n앱의 소스 코드와 앱이 읽는 테이블을 읽은 다음, 무엇을 위한 앱인지, 누구를 위한 것인지, 어떤 데이터를 보여 주거나 기록하는지 알려 주세요. 바꾸기 전에 먼저 이해하고 싶어요. 읽기 전용입니다.`,
      es: (t) =>
        `${t}\n\nLee el código fuente de la app y las tablas que lee, y luego dime para qué sirve, para quién es y qué datos muestra o escribe. Quiero entenderla antes de cambiarla. Solo lectura.`,
      pt: (t) =>
        `${t}\n\nLeia o código-fonte do app e as tabelas que ele lê e depois me diga para que ele serve, para quem é e quais dados ele mostra ou grava. Quero entendê-lo antes de alterá-lo. Somente leitura.`,
      vi: (t) =>
        `${t}\n\nHãy đọc mã nguồn của ứng dụng và các bảng mà nó đọc, rồi cho tôi biết nó dùng để làm gì, dành cho ai, và hiển thị hay ghi những dữ liệu nào. Tôi muốn hiểu nó trước khi thay đổi. Chỉ đọc.`,
      fr: (t) =>
        `${t}\n\nLisez le code source de l'application et les tables qu'elle lit, puis dites-moi à quoi elle sert, à qui elle s'adresse et quelles données elle affiche ou écrit. Je veux la comprendre avant de la modifier. Lecture seule.`,
      de: (t) =>
        `${t}\n\nLesen Sie den Quellcode der App und die Tabellen, die sie liest, und sagen Sie mir dann, wofür sie gedacht ist, für wen sie gedacht ist und welche Daten sie anzeigt oder schreibt. Ich möchte sie verstehen, bevor ich sie ändere. Nur lesend.`,
    },
  },
  {
    key: "airapp-add-feature",
    label: {
      en: "Add a feature",
      "zh-CN": "加一个功能",
      "zh-TW": "加一個功能",
      ja: "機能を追加",
      ko: "기능 추가",
      es: "Añadir una función",
      pt: "Adicionar um recurso",
      vi: "Thêm một tính năng",
      fr: "Ajouter une fonctionnalité",
      de: "Eine Funktion hinzufügen",
    },
    outcome: {
      en: "The new feature in the app, after hearing which files will change.",
      "zh-CN": "应用里加上新功能，动手前先告诉你会改哪些文件。",
      "zh-TW": "應用裡加上新功能，動手前先告訴你會改哪些檔案。",
      ja: "新機能の追加。着手前に変更するファイルを伝えます。",
      ko: "앱에 새 기능 추가. 시작 전에 바꿀 파일을 알려 줍니다.",
      es: "La nueva función en la app, tras decirte qué archivos va a tocar.",
      pt: "O novo recurso no app, depois de te dizer quais arquivos vai mexer.",
      vi: "Tính năng mới trong ứng dụng, sau khi báo trước sẽ sửa những tệp nào.",
      fr: "La nouvelle fonctionnalité, après vous avoir dit quels fichiers seront modifiés.",
      de: "Die neue Funktion in der App, nachdem Sie erfahren, welche Dateien sich ändern.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead the app's current source, then add the feature I describe next. Tell me which files you'll touch before you start.`,
      "zh-CN": (t) =>
        `${t}\n\n请先读这个应用的现有代码，再实现我接下来描述的功能。动手前先告诉我你打算改哪些文件。`,
      "zh-TW": (t) =>
        `${t}\n\n請先讀這個應用的現有程式碼，再實作我接下來描述的功能。動手前先告訴我你打算改哪些檔案。`,
      ja: (t) =>
        `${t}\n\nこのアプリの既存コードを読んでから、次に説明する機能を実装してください。着手前に変更予定のファイルを教えてください。`,
      ko: (t) =>
        `${t}\n\n앱의 현재 소스 코드를 읽은 다음, 제가 이어서 설명하는 기능을 추가해 주세요. 시작하기 전에 어떤 파일을 수정할지 알려 주세요.`,
      es: (t) =>
        `${t}\n\nLee el código fuente actual de la app y luego añade la función que te describa a continuación. Antes de empezar, dime qué archivos vas a tocar.`,
      pt: (t) =>
        `${t}\n\nLeia o código-fonte atual do app e depois adicione o recurso que eu descrever em seguida. Antes de começar, me diga quais arquivos você vai alterar.`,
      vi: (t) =>
        `${t}\n\nHãy đọc mã nguồn hiện tại của ứng dụng, rồi thêm tính năng tôi mô tả tiếp theo. Trước khi bắt đầu, hãy cho tôi biết bạn sẽ sửa những tệp nào.`,
      fr: (t) =>
        `${t}\n\nLisez le code source actuel de l'application, puis ajoutez la fonctionnalité que je décrirai ensuite. Avant de commencer, dites-moi quels fichiers vous allez modifier.`,
      de: (t) =>
        `${t}\n\nLesen Sie den aktuellen Quellcode der App und fügen Sie dann die Funktion hinzu, die ich als Nächstes beschreibe. Sagen Sie mir vor dem Start, welche Dateien Sie anfassen werden.`,
    },
  },
  {
    key: "airapp-debug",
    label: {
      en: "Debug a problem",
      "zh-CN": "排查一个问题",
      "zh-TW": "排查一個問題",
      ja: "不具合を調査",
      ko: "문제 원인 조사",
      es: "Depurar un problema",
      pt: "Depurar um problema",
      vi: "Gỡ lỗi một vấn đề",
      fr: "Déboguer un problème",
      de: "Ein Problem untersuchen",
    },
    outcome: {
      en: "The real cause explained to you before anything gets fixed.",
      "zh-CN": "先给你讲清真正的原因，再动手修。",
      "zh-TW": "先跟你講清真正的原因，再動手修。",
      ja: "修正の前に、本当の原因の説明。",
      ko: "고치기 전에 진짜 원인에 대한 설명.",
      es: "La causa real explicada antes de arreglar nada.",
      pt: "A causa real explicada antes de qualquer correção.",
      vi: "Nguyên nhân thật được giải thích trước khi sửa bất cứ thứ gì.",
      fr: "La vraie cause, expliquée avant toute correction.",
      de: "Die eigentliche Ursache, erklärt, bevor etwas behoben wird.",
    },
    body: {
      en: (t) =>
        `${t}\n\nI'll describe what's going wrong. Read the source, find the actual cause, and explain it to me before you fix anything.`,
      "zh-CN": (t) =>
        `${t}\n\n我会描述出了什么问题。请读代码找出真正的原因，先讲清楚给我听，再动手修。`,
      "zh-TW": (t) =>
        `${t}\n\n我會描述出了什麼問題。請讀程式碼找出真正的原因，先講清楚給我聽，再動手修。`,
      ja: (t) =>
        `${t}\n\n何が起きているかを説明します。コードを読んで本当の原因を突き止め、修正する前に私に説明してください。`,
      ko: (t) =>
        `${t}\n\n무엇이 잘못되고 있는지 설명할게요. 소스 코드를 읽고 실제 원인을 찾아서, 수정하기 전에 저에게 먼저 설명해 주세요.`,
      es: (t) =>
        `${t}\n\nTe describiré lo que va mal. Lee el código fuente, encuentra la causa real y explícamela antes de arreglar nada.`,
      pt: (t) =>
        `${t}\n\nVou descrever o que está dando errado. Leia o código-fonte, encontre a causa real e explique para mim antes de corrigir qualquer coisa.`,
      vi: (t) =>
        `${t}\n\nTôi sẽ mô tả điều gì đang trục trặc. Hãy đọc mã nguồn, tìm ra nguyên nhân thực sự và giải thích cho tôi trước khi sửa bất cứ thứ gì.`,
      fr: (t) =>
        `${t}\n\nJe vais décrire ce qui ne va pas. Lisez le code source, trouvez la cause réelle et expliquez-la-moi avant de corriger quoi que ce soit.`,
      de: (t) =>
        `${t}\n\nIch beschreibe, was schiefläuft. Lesen Sie den Quellcode, finden Sie die tatsächliche Ursache und erklären Sie sie mir, bevor Sie etwas beheben.`,
    },
  },
];

/**
 * Form is the node type that needs these MOST, and it used to be the one type
 * with none: a Form's page is authored by an agent as a single HTML document
 * (see `form-detail-view.tsx`) and there is deliberately no drag-and-drop
 * builder, so "ask your agent" is not one way to edit a form — it is the only
 * way. Falling through to the capability list alone told a user which
 * operations exist without ever saying "you can just ask for a different
 * layout".
 */
const FORM_SCENARIOS: PromptDef[] = [
  {
    key: "form-customize-page",
    label: {
      en: "Redesign this form's page",
      "zh-CN": "帮我定制这个表单",
      "zh-TW": "幫我定制這個表單",
      ja: "このフォームのページを作り直す",
      ko: "이 폼의 페이지 새로 디자인하기",
      es: "Rediseñar la página de este formulario",
      pt: "Redesenhar a página deste formulário",
      vi: "Thiết kế lại trang của biểu mẫu này",
      fr: "Repenser la page de ce formulaire",
      de: "Die Seite dieses Formulars neu gestalten",
    },
    outcome: {
      en: "A redesigned form page to preview, with every field still connected.",
      "zh-CN": "重新设计的表单页面供你预览，原有字段都照常收集。",
      "zh-TW": "重新設計的表單頁面供你預覽，原有欄位都照常收集。",
      ja: "確認用の新しいフォームページ。既存フィールドの連携はそのまま。",
      ko: "미리 볼 수 있는 새 폼 페이지. 기존 필드 연결은 그대로 유지됩니다.",
      es: "Una página del formulario rediseñada para revisar, con todos los campos conectados.",
      pt: "Uma página do formulário redesenhada para revisar, com todos os campos ligados.",
      vi: "Trang biểu mẫu thiết kế lại để bạn xem trước, các trường vẫn được giữ nguyên.",
      fr: "Une page de formulaire repensée à prévisualiser, tous les champs restant reliés.",
      de: "Eine neu gestaltete Formularseite zur Vorschau, alle Felder bleiben verbunden.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead the form's current page source and its field bindings first. Then redesign the page the way I describe next — layout, wording, grouping, and validation hints. Keep every existing field binding working unless I explicitly ask you to change one, and show me the new page before submitting it.`,
      "zh-CN": (t) =>
        `${t}\n\n请先读这个表单当前的页面源码和字段绑定，然后按我接下来的描述重新设计这个页面——排版、文案、分组、填写提示。除非我明确要求，否则所有已有的字段绑定都要保持可用；提交前先把新页面给我看。`,
      "zh-TW": (t) =>
        `${t}\n\n請先讀這個表單目前的頁面原始碼和欄位綁定，然後按我接下來的描述重新設計這個頁面——排版、文案、分組、填寫提示。除非我明確要求，否則所有既有的欄位綁定都要保持可用；提交前先把新頁面給我看。`,
      ja: (t) =>
        `${t}\n\nまずこのフォームの現在のページソースとフィールドバインディングを読んでください。そのうえで、次に説明する内容に沿ってページを作り直してください——レイアウト、文言、グルーピング、入力ヒント。私が明示的に頼まない限り既存のバインディングはすべて動くまま保ち、提出前に新しいページを見せてください。`,
      ko: (t) =>
        `${t}\n\n먼저 이 폼의 현재 페이지 소스와 필드 바인딩을 읽어 주세요. 그런 다음 제가 이어서 설명하는 대로 페이지를 새로 디자인해 주세요. 레이아웃, 문구, 그룹화, 입력 힌트가 대상입니다. 제가 명시적으로 바꿔 달라고 하지 않는 한 기존 필드 바인딩은 모두 계속 동작해야 하며, 제출하기 전에 새 페이지를 보여 주세요.`,
      es: (t) =>
        `${t}\n\nLee primero el código fuente actual de la página del formulario y sus vínculos de campos. Luego rediseña la página como te describa a continuación: diseño, textos, agrupación y sugerencias de validación. Mantén funcionando todos los vínculos de campos existentes salvo que te pida expresamente cambiar alguno, y enséñame la nueva página antes de enviarla.`,
      pt: (t) =>
        `${t}\n\nLeia primeiro o código-fonte atual da página do formulário e os vínculos de campos. Depois redesenhe a página do jeito que eu descrever em seguida — layout, texto, agrupamento e dicas de validação. Mantenha todos os vínculos de campos existentes funcionando, a menos que eu peça explicitamente para mudar algum, e me mostre a nova página antes de enviá-la.`,
      vi: (t) =>
        `${t}\n\nTrước tiên hãy đọc mã nguồn trang hiện tại của biểu mẫu và các liên kết trường của nó. Sau đó thiết kế lại trang theo cách tôi mô tả tiếp theo — bố cục, câu chữ, cách nhóm và gợi ý kiểm tra hợp lệ. Giữ cho mọi liên kết trường hiện có tiếp tục hoạt động trừ khi tôi yêu cầu rõ ràng đổi một liên kết nào đó, và cho tôi xem trang mới trước khi gửi.`,
      fr: (t) =>
        `${t}\n\nLisez d'abord le code source actuel de la page du formulaire et ses liaisons de champs. Puis repensez la page comme je le décrirai ensuite — mise en page, formulation, regroupement et indications de validation. Gardez toutes les liaisons de champs existantes fonctionnelles sauf si je vous demande explicitement d'en changer une, et montrez-moi la nouvelle page avant de la soumettre.`,
      de: (t) =>
        `${t}\n\nLesen Sie zuerst den aktuellen Seitenquellcode des Formulars und seine Feldbindungen. Gestalten Sie die Seite dann so um, wie ich es als Nächstes beschreibe – Layout, Formulierungen, Gruppierung und Validierungshinweise. Lassen Sie alle vorhandenen Feldbindungen funktionsfähig, es sei denn, ich verlange ausdrücklich, eine zu ändern, und zeigen Sie mir die neue Seite, bevor Sie sie einreichen.`,
    },
  },
  {
    key: "form-bindings",
    label: {
      en: "Change which fields it collects",
      "zh-CN": "改这个表单收集哪些字段",
      "zh-TW": "改這個表單收集哪些欄位",
      ja: "収集するフィールドを変える",
      ko: "수집하는 필드 바꾸기",
      es: "Cambiar qué campos recoge",
      pt: "Mudar quais campos ele coleta",
      vi: "Đổi những trường mà nó thu thập",
      fr: "Changer les champs qu'il collecte",
      de: "Ändern, welche Felder es erfasst",
    },
    outcome: {
      en: "Which fields the form collects and skips, then the changes you ask for.",
      "zh-CN": "列出表单收集和漏掉的字段，再按你的要求调整。",
      "zh-TW": "列出表單收集和漏掉的欄位，再按你的要求調整。",
      ja: "フォームが集めるフィールドと漏れているもの、そして依頼どおりの変更。",
      ko: "폼이 받는 필드와 빠진 필드, 그리고 요청한 대로의 변경.",
      es: "Qué campos recoge y cuáles ignora el formulario, y luego los cambios que pidas.",
      pt: "Quais campos o formulário coleta e ignora, e depois as mudanças que pedir.",
      vi: "Biểu mẫu đang thu và bỏ sót trường nào, rồi thay đổi theo yêu cầu của bạn.",
      fr: "Les champs collectés ou ignorés par le formulaire, puis les changements demandés.",
      de: "Welche Felder das Formular erfasst und auslässt, dann Ihre gewünschten Änderungen.",
    },
    body: {
      en: (t) =>
        `${t}\n\nShow me which fields of the target base this form currently writes to, and which of the base's fields it ignores. Then adjust the bindings as I describe — added fields need a matching input on the page, and a removed one must not leave an orphaned input behind.`,
      "zh-CN": (t) =>
        `${t}\n\n请先告诉我这个表单目前写入目标数据表的哪些字段、又漏掉了哪些字段。然后按我的描述调整绑定——新增的字段要在页面上配一个对应的输入框，删掉的字段不能在页面上留下没人接收的输入框。`,
      "zh-TW": (t) =>
        `${t}\n\n請先告訴我這個表單目前寫入目標資料表的哪些欄位、又漏掉了哪些欄位。然後按我的描述調整綁定——新增的欄位要在頁面上配一個對應的輸入框，刪掉的欄位不能在頁面上留下沒人接收的輸入框。`,
      ja: (t) =>
        `${t}\n\nこのフォームが対象ベースのどのフィールドに書き込んでいて、どのフィールドを無視しているかを先に教えてください。そのうえで私の説明に沿ってバインディングを調整してください——追加したフィールドにはページ上の入力欄が必要で、削除したフィールドの入力欄を孤立させたまま残してはいけません。`,
      ko: (t) =>
        `${t}\n\n이 폼이 현재 대상 베이스의 어떤 필드에 쓰고 있고, 베이스의 어떤 필드를 무시하고 있는지 먼저 보여 주세요. 그런 다음 제가 설명하는 대로 바인딩을 조정해 주세요. 추가한 필드에는 페이지에 대응하는 입력란이 있어야 하고, 제거한 필드의 입력란이 페이지에 주인 없이 남아 있으면 안 됩니다.`,
      es: (t) =>
        `${t}\n\nMuéstrame en qué campos de la Base de destino escribe actualmente este formulario y cuáles de los campos de la Base ignora. Luego ajusta los vínculos como te describa: un campo añadido necesita su entrada correspondiente en la página, y uno eliminado no debe dejar una entrada huérfana.`,
      pt: (t) =>
        `${t}\n\nMostre em quais campos da Base de destino este formulário grava hoje e quais campos da Base ele ignora. Depois ajuste os vínculos como eu descrever — um campo adicionado precisa de uma entrada correspondente na página, e um removido não pode deixar uma entrada órfã.`,
      vi: (t) =>
        `${t}\n\nHãy cho tôi xem biểu mẫu này hiện đang ghi vào những trường nào của cơ sở dữ liệu đích, và bỏ qua những trường nào. Sau đó điều chỉnh các liên kết theo mô tả của tôi — trường thêm vào cần có ô nhập tương ứng trên trang, còn trường bị bỏ đi thì không được để lại ô nhập mồ côi.`,
      fr: (t) =>
        `${t}\n\nMontrez-moi dans quels champs de la Base cible ce formulaire écrit actuellement, et quels champs de la Base il ignore. Puis ajustez les liaisons comme je le décrirai — un champ ajouté a besoin d'une saisie correspondante sur la page, et un champ retiré ne doit pas laisser de saisie orpheline.`,
      de: (t) =>
        `${t}\n\nZeigen Sie mir, in welche Felder der Ziel-Base dieses Formular derzeit schreibt und welche Felder der Base es ignoriert. Passen Sie die Bindungen dann so an, wie ich es beschreibe – ein hinzugefügtes Feld braucht ein passendes Eingabefeld auf der Seite, und ein entferntes darf kein verwaistes Eingabefeld zurücklassen.`,
    },
  },
  {
    key: "form-review-submissions",
    label: {
      en: "Review the pending submissions",
      "zh-CN": "审阅待处理的表单提交",
      "zh-TW": "審閱待處理的表單提交",
      ja: "保留中の送信を確認",
      ko: "대기 중인 제출 내용 검토",
      es: "Revisar los envíos pendientes",
      pt: "Revisar os envios pendentes",
      vi: "Xem xét các bài gửi đang chờ",
      fr: "Examiner les envois en attente",
      de: "Die ausstehenden Einsendungen prüfen",
    },
    outcome: {
      en: "A summary and accept/reject advice per submission; you make the call.",
      "zh-CN": "逐条总结待审提交并给出通过/拒绝建议，由你决定。",
      "zh-TW": "逐筆總結待審提交並給出通過／拒絕建議，由你決定。",
      ja: "送信ごとの要約と承認・却下の提案。判断するのはあなたです。",
      ko: "제출 건별 요약과 승인/거절 의견. 결정은 직접 하세요.",
      es: "Un resumen y una recomendación por envío; la decisión es tuya.",
      pt: "Um resumo e uma recomendação por envio; a decisão é sua.",
      vi: "Tóm tắt và gợi ý duyệt/từ chối cho từng bài gửi; bạn là người quyết định.",
      fr: "Un résumé et un avis accepter/refuser par envoi ; c'est vous qui décidez.",
      de: "Pro Einsendung eine Zusammenfassung und Empfehlung; die Entscheidung liegt bei Ihnen.",
    },
    body: {
      en: (t) =>
        `${t}\n\nEvery submission of this form arrives as a pending ChangeRequest rather than a direct write. Go through the ones still awaiting review, summarize what each one wants to add, and flag anything that looks like spam, a duplicate, or a filled-in field that contradicts the rest. Recommend accept/reject per submission — I make the call, you don't merge.`,
      "zh-CN": (t) =>
        `${t}\n\n这个表单的每一次提交都是一条待审批的 ChangeRequest，不是直接写库。请把还没审的逐条过一遍，总结每条想新增什么，并标出疑似垃圾提交、重复提交、或者字段之间自相矛盾的内容。逐条给出通过/驳回的建议——由我拍板，你不要合并。`,
      "zh-TW": (t) =>
        `${t}\n\n這個表單的每一次提交都是一筆待審批的 ChangeRequest，不是直接寫庫。請把還沒審的逐筆過一遍，總結每筆想新增什麼，並標出疑似垃圾提交、重複提交、或者欄位之間自相矛盾的內容。逐筆給出通過/駁回的建議——由我拍板，你不要合併。`,
      ja: (t) =>
        `${t}\n\nこのフォームへの送信は直接書き込みではなく、すべて未承認の ChangeRequest として届きます。まだレビューされていないものを一つずつ確認し、それぞれが何を追加しようとしているか要約し、スパム・重複・他の項目と矛盾する入力を指摘してください。承認/却下の推奨を件ごとに出してください——判断は私がします。マージはしないでください。`,
      ko: (t) =>
        `${t}\n\n이 폼의 제출은 모두 직접 기록되지 않고 대기 중인 ChangeRequest로 들어옵니다. 아직 리뷰되지 않은 것들을 하나씩 살펴보고, 각각이 무엇을 추가하려는지 요약해 주세요. 스팸, 중복, 다른 항목과 모순되는 입력이 있으면 짚어 주세요. 제출마다 승인/거절 의견을 추천해 주세요. 결정은 제가 하니 병합하지 마세요.`,
      es: (t) =>
        `${t}\n\nCada envío de este formulario llega como una ChangeRequest pendiente en lugar de una escritura directa. Revisa las que aún esperan revisión, resume qué quiere añadir cada una y señala todo lo que parezca spam, un duplicado o un campo rellenado que contradiga al resto. Recomienda aceptar o rechazar cada envío: la decisión es mía, tú no fusiones.`,
      pt: (t) =>
        `${t}\n\nCada envio deste formulário chega como uma ChangeRequest pendente, e não como uma gravação direta. Passe pelos que ainda aguardam revisão, resuma o que cada um quer adicionar e sinalize tudo que parecer spam, duplicata ou um campo preenchido que contradiga o resto. Recomende aceitar ou rejeitar cada envio — a decisão é minha, você não mescla.`,
      vi: (t) =>
        `${t}\n\nMỗi bài gửi của biểu mẫu này đến dưới dạng một ChangeRequest đang chờ chứ không phải ghi trực tiếp. Hãy xem lần lượt những bài chưa được xem xét, tóm tắt từng bài muốn thêm gì, và đánh dấu bất cứ thứ gì trông như spam, bản trùng lặp hoặc một trường được điền mâu thuẫn với phần còn lại. Đề xuất chấp nhận hay từ chối cho từng bài gửi — tôi là người quyết định, bạn đừng hợp nhất.`,
      fr: (t) =>
        `${t}\n\nChaque envoi de ce formulaire arrive sous la forme d'une ChangeRequest en attente, et non d'une écriture directe. Passez en revue celles qui attendent encore d'être examinées, résumez ce que chacune veut ajouter et signalez tout ce qui ressemble à du spam, à un doublon ou à un champ rempli qui contredit le reste. Recommandez d'accepter ou de rejeter chaque envoi — c'est moi qui décide, vous ne fusionnez pas.`,
      de: (t) =>
        `${t}\n\nJede Einsendung dieses Formulars kommt als ausstehende ChangeRequest an und nicht als direkter Schreibzugriff. Gehen Sie die noch nicht geprüften durch, fassen Sie zusammen, was jede hinzufügen möchte, und markieren Sie alles, was nach Spam, einem Duplikat oder einem ausgefüllten Feld aussieht, das dem Rest widerspricht. Empfehlen Sie für jede Einsendung Annehmen oder Ablehnen – die Entscheidung treffe ich, Sie führen nichts zusammen.`,
    },
  },
];

const SCENARIOS_BY_TYPE: Record<string, PromptDef[]> = {
  base: BASE_SCENARIOS,
  doc: DOC_SCENARIOS,
  drive: DRIVE_SCENARIOS,
  skill: SKILL_SCENARIOS,
  airapp: AIRAPP_SCENARIOS,
  form: FORM_SCENARIOS,
};

/** Curated prompts that belong in a capability group rather than Scenarios. */
const CONTENT_PROMPTS_BY_TYPE: Partial<Record<string, PromptDef[]>> = {
  doc: [DOC_READ_PROMPT],
};

/**
 * Scenarios for a single COLUMN. Independent of node type — only a Base has
 * fields, and these are what people actually ask an agent to do to one.
 */
const FIELD_SCENARIOS: PromptDef[] = [
  {
    key: "field-clean-values",
    label: {
      en: "Clean up this column's values",
      "zh-CN": "清洗这一列的值",
      "zh-TW": "清洗這一欄的值",
      ja: "この列の値を整える",
      ko: "이 열의 값 정리하기",
      es: "Limpiar los valores de esta columna",
      pt: "Limpar os valores desta coluna",
      vi: "Làm sạch các giá trị của cột này",
      fr: "Nettoyer les valeurs de cette colonne",
      de: "Die Werte dieser Spalte bereinigen",
    },
    outcome: {
      en: "A grouped list of planned fixes to check before any value is changed.",
      "zh-CN": "按问题类型列出打算做的修改，你过目后才会写入。",
      "zh-TW": "按問題類型列出打算做的修改，你過目後才會寫入。",
      ja: "問題の種類別にまとめた修正予定。値を変える前に確認できます。",
      ko: "문제 유형별로 묶은 수정 계획. 값을 바꾸기 전에 확인할 수 있습니다.",
      es: "Una lista agrupada de correcciones para revisar antes de cambiar ningún valor.",
      pt: "Uma lista agrupada de correções para conferir antes de mudar qualquer valor.",
      vi: "Danh sách chỉnh sửa theo nhóm để bạn xem trước khi đổi bất kỳ giá trị nào.",
      fr: "Une liste groupée des corrections prévues, à vérifier avant toute modification.",
      de: "Eine gruppierte Liste geplanter Korrekturen, die Sie vor jeder Änderung prüfen.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead this column across all records and normalize it: consistent casing, spacing, units and formatting, obvious typos fixed. List the changes you intend to make, grouped by the kind of problem, before writing anything.`,
      "zh-CN": (t) =>
        `${t}\n\n请通读所有记录里这一列的值并做归一化：大小写、空格、单位、格式统一，明显的错别字修掉。写入之前先按问题类型分组，列出你打算做的改动。`,
      "zh-TW": (t) =>
        `${t}\n\n請通讀所有記錄裡這一欄的值並做歸一化：大小寫、空格、單位、格式統一，明顯的錯字修掉。寫入之前先按問題類型分組，列出你打算做的改動。`,
      ja: (t) =>
        `${t}\n\n全レコードのこの列を読み、表記を統一してください：大文字小文字・空白・単位・書式の統一、明らかな誤字の修正。書き込む前に、問題の種類ごとにまとめて変更予定を提示してください。`,
      ko: (t) =>
        `${t}\n\n모든 레코드에서 이 열을 읽고 표기를 통일해 주세요. 대소문자, 공백, 단위, 형식을 일관되게 맞추고 명백한 오타는 고쳐 주세요. 쓰기 전에 문제 유형별로 묶어서 어떤 변경을 할 계획인지 먼저 보여 주세요.`,
      es: (t) =>
        `${t}\n\nLee esta columna en todos los registros y normalízala: mayúsculas y minúsculas, espacios, unidades y formato coherentes, y erratas evidentes corregidas. Antes de escribir nada, enumera los cambios que piensas hacer, agrupados por tipo de problema.`,
      pt: (t) =>
        `${t}\n\nLeia esta coluna em todos os registros e normalize-a: maiúsculas e minúsculas, espaçamento, unidades e formatação consistentes, erros de digitação óbvios corrigidos. Antes de gravar qualquer coisa, liste as alterações que pretende fazer, agrupadas por tipo de problema.`,
      vi: (t) =>
        `${t}\n\nHãy đọc cột này trên tất cả bản ghi và chuẩn hóa nó: thống nhất chữ hoa/thường, khoảng trắng, đơn vị và định dạng, sửa các lỗi chính tả rõ ràng. Trước khi ghi bất cứ thứ gì, hãy liệt kê các thay đổi bạn định thực hiện, nhóm theo loại vấn đề.`,
      fr: (t) =>
        `${t}\n\nLisez cette colonne sur tous les enregistrements et normalisez-la : casse, espacement, unités et format cohérents, fautes de frappe évidentes corrigées. Avant d'écrire quoi que ce soit, listez les modifications que vous comptez faire, regroupées par type de problème.`,
      de: (t) =>
        `${t}\n\nLesen Sie diese Spalte über alle Datensätze hinweg und vereinheitlichen Sie sie: einheitliche Groß-/Kleinschreibung, Leerzeichen, Einheiten und Formatierung, offensichtliche Tippfehler korrigiert. Listen Sie vor dem Schreiben die geplanten Änderungen auf, gruppiert nach Art des Problems.`,
    },
  },
  {
    key: "field-fill-blanks",
    label: {
      en: "Fill in the blanks",
      "zh-CN": "补全这一列的空值",
      "zh-TW": "補全這一欄的空值",
      ja: "空欄を埋める",
      ko: "빈칸 채우기",
      es: "Rellenar los huecos",
      pt: "Preencher os vazios",
      vi: "Điền vào chỗ trống",
      fr: "Remplir les blancs",
      de: "Lücken füllen",
    },
    outcome: {
      en: "Empty cells filled from each record's other fields, with sources; no guessing.",
      "zh-CN": "根据记录里的其它字段补上空值并注明来源，不瞎猜。",
      "zh-TW": "根據記錄裡的其他欄位補上空值並註明來源，不亂猜。",
      ja: "他のフィールドから空欄を埋め、根拠も示します。推測はしません。",
      ko: "다른 필드를 근거로 빈칸을 채우고 출처를 밝힙니다. 추측은 하지 않습니다.",
      es: "Los huecos rellenados a partir de otros campos, con su origen; sin inventar.",
      pt: "Os vazios preenchidos a partir de outros campos, com a origem; sem chutes.",
      vi: "Ô trống được điền từ các trường khác, có nêu nguồn; không đoán bừa.",
      fr: "Les cases vides remplies d'après les autres champs, sources à l'appui, sans deviner.",
      de: "Leere Werte aus den anderen Feldern ergänzt, mit Quelle; ohne Raten.",
    },
    body: {
      en: (t) =>
        `${t}\n\nFind the records where this field is empty. For each one, work out a value from the record's OTHER fields and tell me where you got it. If a record doesn't have enough information, leave it empty and say so — do not guess.`,
      "zh-CN": (t) =>
        `${t}\n\n请找出这个字段为空的记录。对每一条，从该记录的其他字段推出一个值，并说明你的依据。如果某条记录信息不足，就留空并告诉我——不要猜。`,
      "zh-TW": (t) =>
        `${t}\n\n請找出這個欄位為空的記錄。對每一筆，從該記錄的其他欄位推出一個值，並說明你的依據。如果某筆記錄資訊不足，就留空並告訴我——不要猜。`,
      ja: (t) =>
        `${t}\n\nこのフィールドが空のレコードを探してください。各レコードについて、他のフィールドから値を導き、その根拠を示してください。情報が足りないレコードは空のままにして、その旨を伝えてください——推測はしないでください。`,
      ko: (t) =>
        `${t}\n\n이 필드가 비어 있는 레코드를 찾아 주세요. 각 레코드에 대해 그 레코드의 다른 필드로부터 값을 추론하고 근거를 알려 주세요. 정보가 충분하지 않은 레코드는 비워 두고 그렇게 말해 주세요. 추측하지 마세요.`,
      es: (t) =>
        `${t}\n\nBusca los registros en los que este campo esté vacío. Para cada uno, deduce un valor a partir de los OTROS campos del registro y dime de dónde lo sacaste. Si un registro no tiene información suficiente, déjalo vacío y dilo: no adivines.`,
      pt: (t) =>
        `${t}\n\nEncontre os registros em que este campo está vazio. Para cada um, deduza um valor a partir dos OUTROS campos do registro e me diga de onde tirou. Se um registro não tiver informação suficiente, deixe-o vazio e avise — não adivinhe.`,
      vi: (t) =>
        `${t}\n\nHãy tìm các bản ghi có trường này đang trống. Với mỗi bản ghi, hãy suy ra một giá trị từ các trường KHÁC của bản ghi đó và cho tôi biết bạn lấy từ đâu. Nếu một bản ghi không đủ thông tin, hãy để trống và nói rõ — đừng đoán.`,
      fr: (t) =>
        `${t}\n\nTrouvez les enregistrements dont ce champ est vide. Pour chacun, déduisez une valeur à partir des AUTRES champs de l'enregistrement et dites-moi d'où vous la tenez. Si un enregistrement n'a pas assez d'informations, laissez-le vide et signalez-le — ne devinez pas.`,
      de: (t) =>
        `${t}\n\nFinden Sie die Datensätze, bei denen dieses Feld leer ist. Leiten Sie für jeden einen Wert aus den ANDEREN Feldern des Datensatzes ab und sagen Sie mir, woher Sie ihn haben. Wenn ein Datensatz nicht genug Informationen enthält, lassen Sie ihn leer und sagen Sie das – raten Sie nicht.`,
    },
  },
  {
    key: "field-audit",
    intent: "read-only",
    label: {
      en: "Audit this column for bad data",
      "zh-CN": "检查这一列有没有脏数据",
      "zh-TW": "檢查這一欄有沒有髒資料",
      ja: "この列の異常値を洗い出す",
      ko: "이 열의 잘못된 데이터 점검",
      es: "Auditar esta columna en busca de datos erróneos",
      pt: "Auditar esta coluna em busca de dados ruins",
      vi: "Rà soát cột này để tìm dữ liệu xấu",
      fr: "Auditer cette colonne à la recherche de données erronées",
      de: "Diese Spalte auf fehlerhafte Daten prüfen",
    },
    outcome: {
      en: "A report of odd values, outliers and placeholders; nothing is changed.",
      "zh-CN": "一份异常值、离群值和占位内容的报告，不做任何改动。",
      "zh-TW": "一份異常值、離群值和佔位內容的報告，不做任何改動。",
      ja: "おかしな値・外れ値・仮の値のレポート。何も変更しません。",
      ko: "이상한 값, 이상치, 임시 값에 대한 보고서. 아무것도 바꾸지 않습니다.",
      es: "Un informe de valores raros, atípicos y de relleno; no se cambia nada.",
      pt: "Um relatório de valores estranhos, fora da curva e de preenchimento; nada muda.",
      vi: "Báo cáo các giá trị lạ, ngoại lệ và giá trị tạm; không thay đổi gì.",
      fr: "Un rapport des valeurs suspectes, aberrantes ou provisoires ; rien n'est modifié.",
      de: "Ein Bericht über auffällige Werte, Ausreißer und Platzhalter; nichts wird geändert.",
    },
    body: {
      en: (t) =>
        `${t}\n\nGo through this column and report what looks wrong: values that don't fit the field's type or intent, outliers, duplicates that should be one value, and anything that reads like a placeholder. Read-only — report first, change nothing.`,
      "zh-CN": (t) =>
        `${t}\n\n请过一遍这一列，报告看起来不对的地方：不符合字段类型或用途的值、异常值、本该是同一个值的重复写法、以及看起来像占位符的内容。只读——先出报告，什么都别改。`,
      "zh-TW": (t) =>
        `${t}\n\n請過一遍這一欄，報告看起來不對的地方：不符合欄位型別或用途的值、異常值、本該是同一個值的重複寫法、以及看起來像佔位符的內容。唯讀——先出報告，什麼都別改。`,
      ja: (t) =>
        `${t}\n\nこの列を一通り確認し、おかしいと思われる箇所を報告してください：フィールドの型や意図に合わない値、外れ値、本来は同一であるべき表記ゆれ、プレースホルダーに見えるもの。読み取り専用——まず報告し、何も変更しないでください。`,
      ko: (t) =>
        `${t}\n\n이 열을 살펴보고 이상해 보이는 것을 보고해 주세요. 필드의 유형이나 의도에 맞지 않는 값, 이상치, 하나의 값이어야 하는데 달리 적힌 중복, 자리 표시자처럼 보이는 내용이 대상입니다. 읽기 전용입니다. 먼저 보고하고 아무것도 바꾸지 마세요.`,
      es: (t) =>
        `${t}\n\nRevisa esta columna e infórmame de lo que parezca incorrecto: valores que no encajan con el tipo o la finalidad del campo, valores atípicos, duplicados que deberían ser un solo valor y cualquier cosa que parezca un marcador de posición. Solo lectura: informa primero y no cambies nada.`,
      pt: (t) =>
        `${t}\n\nPercorra esta coluna e relate o que parecer errado: valores que não combinam com o tipo ou a intenção do campo, valores atípicos, duplicatas que deveriam ser um único valor e qualquer coisa que pareça um marcador de posição. Somente leitura — relate primeiro e não altere nada.`,
      vi: (t) =>
        `${t}\n\nHãy xem qua cột này và báo cáo những gì trông sai: giá trị không khớp với kiểu hoặc mục đích của trường, giá trị ngoại lai, các bản trùng lẽ ra chỉ là một giá trị, và bất cứ thứ gì trông như giá trị giữ chỗ. Chỉ đọc — báo cáo trước, đừng thay đổi gì.`,
      fr: (t) =>
        `${t}\n\nParcourez cette colonne et signalez ce qui semble erroné : valeurs qui ne correspondent pas au type ou à l'objet du champ, valeurs aberrantes, doublons qui devraient être une seule valeur et tout ce qui ressemble à un texte provisoire. Lecture seule — rapportez d'abord, ne modifiez rien.`,
      de: (t) =>
        `${t}\n\nGehen Sie diese Spalte durch und melden Sie, was falsch aussieht: Werte, die nicht zu Typ oder Zweck des Feldes passen, Ausreißer, Duplikate, die ein einziger Wert sein sollten, und alles, was wie ein Platzhalter wirkt. Nur lesend – erst berichten, nichts ändern.`,
    },
  },
  {
    key: "field-redesign",
    label: {
      en: "Change this column's type or options",
      "zh-CN": "改这一列的类型或选项",
      "zh-TW": "改這一欄的型別或選項",
      ja: "この列の型・選択肢を変える",
      ko: "이 열의 유형·옵션 바꾸기",
      es: "Cambiar el tipo o las opciones de esta columna",
      pt: "Mudar o tipo ou as opções desta coluna",
      vi: "Đổi kiểu hoặc tùy chọn của cột này",
      fr: "Changer le type ou les options de cette colonne",
      de: "Typ oder Optionen dieser Spalte ändern",
    },
    outcome: {
      en: "What existing values would be lost or converted, before you say go.",
      "zh-CN": "先告诉你现有的值会丢失或转换哪些，你同意后才改。",
      "zh-TW": "先告訴你現有的值會遺失或轉換哪些，你同意後才改。",
      ja: "既存の値で失われるもの・変換されるもの。了承するまで変更しません。",
      ko: "기존 값 중 사라지거나 변환될 것. 허락하기 전에는 바꾸지 않습니다.",
      es: "Qué valores actuales se perderían o convertirían, antes de que des el visto bueno.",
      pt: "Quais valores atuais seriam perdidos ou convertidos, antes do seu sinal verde.",
      vi: "Những giá trị hiện có sẽ mất hoặc phải chuyển đổi, trước khi bạn đồng ý.",
      fr: "Les valeurs existantes perdues ou converties, avant votre feu vert.",
      de: "Welche vorhandenen Werte verloren gingen oder umgewandelt würden, vor Ihrer Freigabe.",
    },
    body: {
      en: (t) =>
        `${t}\n\nI want to change how this field is defined — its type, its options, or whether it's required. Read the values that are already in it, tell me what would be lost or need converting, and wait for my go-ahead before changing the schema.`,
      "zh-CN": (t) =>
        `${t}\n\n我想改这个字段的定义——类型、选项、或者是否必填。请先读现有的值，告诉我改了之后哪些数据会丢失或需要转换，等我点头再动表结构。`,
      "zh-TW": (t) =>
        `${t}\n\n我想改這個欄位的定義——型別、選項、或者是否必填。請先讀現有的值，告訴我改了之後哪些資料會遺失或需要轉換，等我點頭再動表結構。`,
      ja: (t) =>
        `${t}\n\nこのフィールドの定義——型、選択肢、必須かどうか——を変更したいです。既存の値を読み、変更によって失われるもの・変換が必要なものを教えてください。スキーマの変更は私の承認を待ってから行ってください。`,
      ko: (t) =>
        `${t}\n\n이 필드의 정의(유형, 옵션, 필수 여부)를 바꾸고 싶어요. 이미 들어 있는 값을 읽고, 무엇이 손실되거나 변환이 필요한지 알려 주세요. 스키마를 변경하기 전에 제 확인을 기다려 주세요.`,
      es: (t) =>
        `${t}\n\nQuiero cambiar cómo está definido este campo: su tipo, sus opciones o si es obligatorio. Lee los valores que ya contiene, dime qué se perdería o habría que convertir y espera mi visto bueno antes de cambiar el esquema.`,
      pt: (t) =>
        `${t}\n\nQuero mudar como este campo é definido — seu tipo, suas opções ou se é obrigatório. Leia os valores que já estão nele, me diga o que seria perdido ou precisaria ser convertido e espere o meu aval antes de alterar o esquema.`,
      vi: (t) =>
        `${t}\n\nTôi muốn thay đổi cách định nghĩa trường này — kiểu, các tùy chọn hoặc việc có bắt buộc hay không. Hãy đọc các giá trị đang có trong đó, cho tôi biết điều gì sẽ mất hoặc cần chuyển đổi, và chờ tôi đồng ý trước khi thay đổi cấu trúc.`,
      fr: (t) =>
        `${t}\n\nJe veux changer la définition de ce champ — son type, ses options ou son caractère obligatoire. Lisez les valeurs qu'il contient déjà, dites-moi ce qui serait perdu ou devrait être converti, et attendez mon feu vert avant de modifier le schéma.`,
      de: (t) =>
        `${t}\n\nIch möchte ändern, wie dieses Feld definiert ist – seinen Typ, seine Optionen oder ob es ein Pflichtfeld ist. Lesen Sie die bereits enthaltenen Werte, sagen Sie mir, was verloren ginge oder konvertiert werden müsste, und warten Sie auf mein Okay, bevor Sie das Schema ändern.`,
    },
  },
];

/**
 * Scenarios for a single CELL, opened from a property row on the record page.
 *
 * Deliberately the narrowest set in the file: someone who clicked the icon next
 * to one value wants that value changed, explained, or derived — not a sweep.
 */
const CELL_SCENARIOS: PromptDef[] = [
  {
    key: "cell-rewrite",
    label: {
      en: "Rewrite this value",
      "zh-CN": "改写这一格的值",
      "zh-TW": "改寫這一格的值",
      ja: "この値を書き直す",
      ko: "이 값 다시 쓰기",
      es: "Reescribir este valor",
      pt: "Reescrever este valor",
      vi: "Viết lại giá trị này",
      fr: "Réécrire cette valeur",
      de: "Diesen Wert umschreiben",
    },
    outcome: {
      en: "The old and new value side by side, in the style you pick, same meaning.",
      "zh-CN": "按你选的风格改写，新旧对照给你看，意思不变。",
      "zh-TW": "按你選的風格改寫，新舊對照給你看，意思不變。",
      ja: "選んだスタイルで書き直し、新旧を並べて表示。意味は変えません。",
      ko: "고른 스타일로 다시 쓰고, 이전 값과 나란히 보여 줍니다. 의미는 그대로.",
      es: "El valor antiguo y el nuevo lado a lado, con el estilo que elijas y el mismo sentido.",
      pt: "O valor antigo e o novo lado a lado, no estilo que escolher, mesmo sentido.",
      vi: "Giá trị cũ và mới đặt cạnh nhau, theo phong cách bạn chọn, giữ nguyên ý.",
      fr: "L'ancienne et la nouvelle valeur côte à côte, dans le style choisi, même sens.",
      de: "Alter und neuer Wert nebeneinander, im gewählten Stil, mit gleicher Bedeutung.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead the current value, then rewrite it the way I describe next. Direction: {{slot:Style|more concise|more concise,more formal,friendlier,more detailed}}. Show me the old and the new value side by side before submitting, and don't change the meaning unless I asked you to.`,
      "zh-CN": (t) =>
        `${t}\n\n先读当前的值，然后按我接下来的要求改写它。方向：{{slot:风格|更简洁|更简洁,更正式,更亲切,更详细}}。提交前把旧值和新值并排给我看；除非我明确要求，不要改变原意。`,
      "zh-TW": (t) =>
        `${t}\n\n先讀目前的值，然後按我接下來的要求改寫它。方向：{{slot:風格|更簡潔|更簡潔,更正式,更親切,更詳細}}。提交前把舊值和新值並排給我看；除非我明確要求，不要改變原意。`,
      ja: (t) =>
        `${t}\n\n現在の値を読んだうえで、次に伝える要件どおりに書き直してください。方向性：{{slot:スタイル|より簡潔に|より簡潔に,よりフォーマルに,より親しみやすく,より詳しく}}。提出前に旧値と新値を並べて見せ、依頼がない限り意味を変えないでください。`,
      ko: (t) =>
        `${t}\n\n현재 값을 읽은 다음, 제가 이어서 설명하는 대로 다시 써 주세요. 방향: {{slot:스타일|더 간결하게|더 간결하게,더 격식 있게,더 친근하게,더 자세하게}}. 제출하기 전에 이전 값과 새 값을 나란히 보여 주시고, 제가 요청하지 않는 한 의미는 바꾸지 마세요.`,
      es: (t) =>
        `${t}\n\nLee el valor actual y luego reescríbelo como te describa a continuación. Dirección: {{slot:Estilo|más conciso|más conciso,más formal,más cercano,más detallado}}. Enséñame el valor antiguo y el nuevo lado a lado antes de enviarlo y no cambies el significado salvo que te lo haya pedido.`,
      pt: (t) =>
        `${t}\n\nLeia o valor atual e depois reescreva-o do jeito que eu descrever em seguida. Direção: {{slot:Estilo|mais conciso|mais conciso,mais formal,mais amigável,mais detalhado}}. Mostre o valor antigo e o novo lado a lado antes de enviar e não mude o significado, a menos que eu tenha pedido.`,
      vi: (t) =>
        `${t}\n\nHãy đọc giá trị hiện tại, rồi viết lại theo cách tôi mô tả tiếp theo. Hướng: {{slot:Phong cách|ngắn gọn hơn|ngắn gọn hơn,trang trọng hơn,thân thiện hơn,chi tiết hơn}}. Trước khi gửi, hãy cho tôi xem giá trị cũ và mới cạnh nhau, và đừng thay đổi ý nghĩa trừ khi tôi yêu cầu.`,
      fr: (t) =>
        `${t}\n\nLisez la valeur actuelle, puis réécrivez-la comme je le décrirai ensuite. Orientation : {{slot:Style|plus concis|plus concis,plus formel,plus chaleureux,plus détaillé}}. Montrez-moi l'ancienne et la nouvelle valeur côte à côte avant de soumettre, et ne changez pas le sens sauf si je vous l'ai demandé.`,
      de: (t) =>
        `${t}\n\nLesen Sie den aktuellen Wert und schreiben Sie ihn dann so um, wie ich es als Nächstes beschreibe. Richtung: {{slot:Stil|knapper|knapper,förmlicher,freundlicher,ausführlicher}}. Zeigen Sie mir vor dem Einreichen den alten und den neuen Wert nebeneinander und ändern Sie die Bedeutung nicht, es sei denn, ich habe darum gebeten.`,
    },
  },
  {
    key: "cell-derive",
    label: {
      en: "Fill it in from the other fields",
      "zh-CN": "根据其它字段推出这一格",
      "zh-TW": "根據其他欄位推出這一格",
      ja: "他のフィールドから埋める",
      ko: "다른 필드로 채우기",
      es: "Rellenarlo a partir de los otros campos",
      pt: "Preencher a partir dos outros campos",
      vi: "Điền từ các trường khác",
      fr: "La remplir à partir des autres champs",
      de: "Aus den anderen Feldern ableiten",
    },
    outcome: {
      en: "A value worked out from the record's other fields, showing how; no guessing.",
      "zh-CN": "根据这条记录的其它字段推出的值，并说明推法，不瞎猜。",
      "zh-TW": "根據這筆記錄的其他欄位推出的值，並說明推法，不亂猜。",
      ja: "レコードの他のフィールドから導いた値と、その根拠。推測はしません。",
      ko: "레코드의 다른 필드로 도출한 값과 그 과정. 추측은 하지 않습니다.",
      es: "Un valor deducido de los otros campos del registro, explicando cómo; sin inventar.",
      pt: "Um valor deduzido dos outros campos do registro, mostrando como; sem chutes.",
      vi: "Giá trị suy ra từ các trường khác của bản ghi, kèm cách suy; không đoán bừa.",
      fr: "Une valeur déduite des autres champs, avec le raisonnement ; sans deviner.",
      de: "Ein aus den anderen Feldern abgeleiteter Wert, mit Herleitung; ohne Raten.",
    },
    body: {
      en: (t) =>
        `${t}\n\nWork out what this value should be from the record's OTHER fields. Tell me which fields you used and how you got there. If the record doesn't carry enough information, say so and leave it as it is — do not guess.`,
      "zh-CN": (t) =>
        `${t}\n\n请根据这条记录的其他字段推算这一格应该是什么，并说明你用了哪些字段、怎么推出来的。如果记录里的信息不足以推断，就直说并保持原样——不要猜。`,
      "zh-TW": (t) =>
        `${t}\n\n請根據這筆記錄的其他欄位推算這一格應該是什麼，並說明你用了哪些欄位、怎麼推出來的。如果記錄裡的資訊不足以推斷，就直說並保持原樣——不要猜。`,
      ja: (t) =>
        `${t}\n\nこのレコードの他のフィールドから、この値がどうあるべきかを導いてください。使ったフィールドと導出の筋道を示すこと。情報が足りなければその旨を伝え、値はそのままにしてください——推測は不要です。`,
      ko: (t) =>
        `${t}\n\n이 레코드의 다른 필드로부터 이 값이 무엇이어야 하는지 추론해 주세요. 어떤 필드를 썼고 어떻게 도출했는지 알려 주세요. 레코드에 정보가 충분하지 않으면 그렇게 말하고 값은 그대로 두세요. 추측하지 마세요.`,
      es: (t) =>
        `${t}\n\nDeduce cuál debería ser este valor a partir de los OTROS campos del registro. Dime qué campos usaste y cómo llegaste a él. Si el registro no tiene información suficiente, dilo y déjalo como está: no adivines.`,
      pt: (t) =>
        `${t}\n\nDeduza qual deve ser este valor a partir dos OUTROS campos do registro. Diga quais campos usou e como chegou a ele. Se o registro não tiver informação suficiente, avise e deixe como está — não adivinhe.`,
      vi: (t) =>
        `${t}\n\nHãy suy ra giá trị này nên là gì từ các trường KHÁC của bản ghi. Cho tôi biết bạn đã dùng những trường nào và suy ra bằng cách nào. Nếu bản ghi không đủ thông tin, hãy nói rõ và giữ nguyên — đừng đoán.`,
      fr: (t) =>
        `${t}\n\nDéduisez ce que devrait être cette valeur à partir des AUTRES champs de l'enregistrement. Dites-moi quels champs vous avez utilisés et comment vous y êtes arrivé. Si l'enregistrement ne contient pas assez d'informations, dites-le et laissez la valeur telle quelle — ne devinez pas.`,
      de: (t) =>
        `${t}\n\nLeiten Sie aus den ANDEREN Feldern des Datensatzes ab, was dieser Wert sein sollte. Sagen Sie mir, welche Felder Sie verwendet haben und wie Sie darauf gekommen sind. Wenn der Datensatz nicht genug Informationen enthält, sagen Sie das und lassen Sie den Wert, wie er ist – raten Sie nicht.`,
    },
  },
  {
    key: "cell-explain",
    intent: "read-only",
    label: {
      en: "Explain this value",
      "zh-CN": "解释这一格为什么是这样",
      "zh-TW": "解釋這一格為什麼是這樣",
      ja: "この値の理由を説明",
      ko: "이 값 설명",
      es: "Explicar este valor",
      pt: "Explicar este valor",
      vi: "Giải thích giá trị này",
      fr: "Expliquer cette valeur",
      de: "Diesen Wert erklären",
    },
    outcome: {
      en: "What this value means, who last changed it, and whether it fits the rest.",
      "zh-CN": "这个值是什么意思、最近谁改的、和其它数据是否一致。",
      "zh-TW": "這個值是什麼意思、最近誰改的、和其他資料是否一致。",
      ja: "この値の意味、最後に誰が変えたか、他と整合しているか。",
      ko: "이 값의 의미, 마지막으로 누가 바꿨는지, 나머지와 맞는지.",
      es: "Qué significa este valor, quién lo cambió por última vez y si encaja con el resto.",
      pt: "O que este valor significa, quem mudou por último e se bate com o resto.",
      vi: "Giá trị này nghĩa là gì, ai sửa gần nhất và có khớp với phần còn lại không.",
      fr: "Ce que signifie cette valeur, qui l'a modifiée en dernier, et si elle est cohérente.",
      de: "Was dieser Wert bedeutet, wer ihn zuletzt geändert hat und ob er zum Rest passt.",
    },
    body: {
      en: (t) =>
        `${t}\n\nTell me what this value means, when and by whom it last changed, and whether it is consistent with the rest of the record and with the same field on comparable records. Read-only — change nothing.`,
      "zh-CN": (t) =>
        `${t}\n\n请告诉我这个值是什么意思、最近一次是谁在什么时候改的，以及它跟这条记录的其他字段、跟同类记录的这个字段比是否自洽。只读——什么都不要改。`,
      "zh-TW": (t) =>
        `${t}\n\n請告訴我這個值是什麼意思、最近一次是誰在什麼時候改的，以及它跟這筆記錄的其他欄位、跟同類記錄的這個欄位比是否自洽。唯讀——什麼都不要改。`,
      ja: (t) =>
        `${t}\n\nこの値の意味、最後に誰がいつ変更したか、そしてレコード内の他の項目や同種レコードの同じフィールドと整合しているかを教えてください。読み取り専用——何も変更しないでください。`,
      ko: (t) =>
        `${t}\n\n이 값이 무엇을 의미하는지, 마지막으로 언제 누가 바꿨는지, 그리고 레코드의 나머지 내용 및 비슷한 레코드의 같은 필드와 일관되는지 알려 주세요. 읽기 전용입니다. 아무것도 바꾸지 마세요.`,
      es: (t) =>
        `${t}\n\nDime qué significa este valor, cuándo y quién lo cambió por última vez, y si es coherente con el resto del registro y con el mismo campo en registros comparables. Solo lectura: no cambies nada.`,
      pt: (t) =>
        `${t}\n\nMe diga o que este valor significa, quando e por quem foi alterado pela última vez e se ele é coerente com o resto do registro e com o mesmo campo em registros comparáveis. Somente leitura — não altere nada.`,
      vi: (t) =>
        `${t}\n\nHãy cho tôi biết giá trị này có nghĩa là gì, lần gần nhất ai đã đổi và khi nào, và nó có nhất quán với phần còn lại của bản ghi cũng như với cùng trường ở các bản ghi tương tự không. Chỉ đọc — đừng thay đổi gì.`,
      fr: (t) =>
        `${t}\n\nDites-moi ce que signifie cette valeur, quand et par qui elle a été modifiée pour la dernière fois, et si elle est cohérente avec le reste de l'enregistrement et avec le même champ sur des enregistrements comparables. Lecture seule — ne modifiez rien.`,
      de: (t) =>
        `${t}\n\nSagen Sie mir, was dieser Wert bedeutet, wann und von wem er zuletzt geändert wurde und ob er zum Rest des Datensatzes und zum selben Feld bei vergleichbaren Datensätzen passt. Nur lesend – ändern Sie nichts.`,
    },
  },
];

/**
 * A `skill` cell is a skill that lives in a record, so it offers exactly what a
 * Skill node offers, plus the one thing a node never needs: writing it from the
 * record it belongs to. `skill-cell-write` is the key an empty cell opens on.
 */
const SKILL_CELL_SCENARIOS: PromptDef[] = [
  ...SKILL_SCENARIOS,
  {
    key: "skill-cell-write",
    label: {
      en: "Write this record's skill",
      "zh-CN": "让 AI 写这一行的技能",
      "zh-TW": "讓 AI 寫這一列的技能",
      ja: "このレコードのスキルを書く",
      ko: "이 레코드의 스킬 작성하기",
      es: "Escribir la skill de este registro",
      pt: "Escrever a skill deste registro",
      vi: "Viết kỹ năng cho bản ghi này",
      fr: "Écrire la compétence de cet enregistrement",
      de: "Skill für diesen Datensatz schreiben",
    },
    outcome: {
      en: "A `SKILL.md` for agents and a `README.html` for people, saved in this cell.",
      "zh-CN": "给智能体看的 `SKILL.md` 和给人看的 `README.html`，存进这一格。",
      "zh-TW": "給智慧代理看的 `SKILL.md` 和給人看的 `README.html`，存進這一格。",
      ja: "エージェント用の `SKILL.md` と、人が読む `README.html` をこのセルに保存。",
      ko: "에이전트용 `SKILL.md`와 사람이 읽는 `README.html`을 이 셀에 저장합니다.",
      es: "Un `SKILL.md` para agentes y un `README.html` para personas, guardados en esta celda.",
      pt: "Um `SKILL.md` para agentes e um `README.html` para pessoas, salvos nesta célula.",
      vi: "`SKILL.md` cho tác nhân và `README.html` cho người đọc, lưu ngay trong ô này.",
      fr: "Un `SKILL.md` pour les agents et un `README.html` pour les personnes, enregistrés dans cette cellule.",
      de: "Eine `SKILL.md` für Agenten und eine `README.html` für Menschen, in dieser Zelle gespeichert.",
    },
    body: {
      en: (t) =>
        `${t}\n\nWrite the skill for this record. Read the record's other fields and anything they link to, then work out how this particular job is done here: what is delivered and where it lives, the steps in order and whether a person or an agent does each one, how to tell it is done right, how to keep it running, and what must not be touched. Ask me about anything you cannot find instead of guessing, and mark what is still unknown. Never write passwords or keys into it.\n\nSave two files in this field: \`SKILL.md\` (start it with frontmatter holding \`name\` and a one-line \`description\`) for the next agent, and \`README.html\`, one self-contained page a person can read, following the ${AGENT_BRAND.displayName} guide \`skill-readme\` (\`busabase_guide\` over MCP, or \`${AGENT_BRAND.cliPackage} guide skill-readme\`). If the field already holds files, improve them rather than starting over. Show me the outline before you save.`,
      "zh-CN": (t) =>
        `${t}\n\n请为这条记录写一份技能。先读这条记录的其他字段和它们关联的内容，弄清楚这件事在这里具体怎么做：交付什么、东西在哪；按顺序有哪些步骤，每一步是人做还是智能体做；怎样算做对了；之后怎么运维；哪些东西不能动。查不到的先问我，不要猜，还不知道的写明「待补」。不要把密码或密钥写进去。\n\n在这个字段里存两个文件：给下一个智能体看的 \`SKILL.md\`（开头用 frontmatter 写好 \`name\` 和一句话的 \`description\`），以及给人看的 \`README.html\`，单独一页、能直接打开，按 ${AGENT_BRAND.displayName} 指南 \`skill-readme\` 来写（MCP 用 \`busabase_guide\`，或 \`${AGENT_BRAND.cliPackage} guide skill-readme\`）。如果这个字段里已经有文件，就在原有基础上改进，不要推倒重来。保存前先给我看提纲。`,
      "zh-TW": (t) =>
        `${t}\n\n請為這筆記錄寫一份技能。先讀這筆記錄的其他欄位和它們關聯的內容，弄清楚這件事在這裡具體怎麼做：交付什麼、東西在哪；按順序有哪些步驟，每一步是人做還是智慧代理做；怎樣算做對了；之後怎麼維運；哪些東西不能動。查不到的先問我，不要猜，還不知道的寫明「待補」。不要把密碼或金鑰寫進去。\n\n在這個欄位裡存兩個檔案：給下一個智慧代理看的 \`SKILL.md\`（開頭用 frontmatter 寫好 \`name\` 和一句話的 \`description\`），以及給人看的 \`README.html\`，單獨一頁、能直接開啟，依照 ${AGENT_BRAND.displayName} 指南 \`skill-readme\` 來寫（MCP 用 \`busabase_guide\`，或 \`${AGENT_BRAND.cliPackage} guide skill-readme\`）。如果這個欄位裡已經有檔案，就在原有基礎上改進，不要全部重寫。儲存前先給我看大綱。`,
      ja: (t) =>
        `${t}\n\nこのレコードのスキルを書いてください。まずレコードの他のフィールドとリンク先を読み、この仕事がここで具体的にどう進むのかを把握してください：何を納品し、どこにあるか。順番どおりの手順と、それぞれ人とエージェントのどちらが行うか。正しくできたと判断する基準。その後の運用方法。触ってはいけないもの。見つからないことは推測せずに私に確認し、未確定の点は未確定と明記してください。パスワードや鍵は書かないでください。\n\nこのフィールドに 2 つのファイルを保存してください。次のエージェント用の \`SKILL.md\`（冒頭の frontmatter に \`name\` と 1 行の \`description\`）と、人が読む単独ページの \`README.html\` です。\`README.html\` は ${AGENT_BRAND.displayName} ガイド \`skill-readme\`（MCP の \`busabase_guide\`、または \`${AGENT_BRAND.cliPackage} guide skill-readme\`）に従ってください。すでにファイルがある場合は、作り直さずに改善してください。保存する前に構成案を見せてください。`,
      ko: (t) =>
        `${t}\n\n이 레코드의 스킬을 작성해 주세요. 먼저 레코드의 다른 필드와 연결된 내용을 읽고, 이 일이 여기서 구체적으로 어떻게 진행되는지 파악해 주세요: 무엇을 전달하고 어디에 있는지, 순서대로 어떤 단계가 있고 각 단계를 사람과 에이전트 중 누가 하는지, 제대로 됐는지 어떻게 확인하는지, 이후 어떻게 운영하는지, 무엇을 건드리면 안 되는지. 찾을 수 없는 내용은 추측하지 말고 저에게 묻고, 아직 모르는 것은 그렇게 표시해 주세요. 비밀번호나 키는 쓰지 마세요.\n\n이 필드에 두 파일을 저장해 주세요. 다음 에이전트를 위한 \`SKILL.md\`(맨 앞 frontmatter에 \`name\`과 한 줄 \`description\`)와, 사람이 읽는 독립된 한 페이지 \`README.html\`입니다. \`README.html\`은 ${AGENT_BRAND.displayName} 가이드 \`skill-readme\`(MCP의 \`busabase_guide\` 또는 \`${AGENT_BRAND.cliPackage} guide skill-readme\`)를 따라 주세요. 이미 파일이 있으면 새로 쓰지 말고 개선해 주세요. 저장하기 전에 개요를 보여 주세요.`,
      es: (t) =>
        `${t}\n\nEscribe la skill de este registro. Lee los demás campos del registro y lo que enlacen, y averigua cómo se hace aquí este trabajo en concreto: qué se entrega y dónde está, los pasos en orden y si cada uno lo hace una persona o un agente, cómo saber que está bien hecho, cómo mantenerlo en marcha y qué no se debe tocar. Pregúntame lo que no encuentres en lugar de suponerlo y marca lo que aún no se sepa. No escribas nunca contraseñas ni claves.\n\nGuarda dos archivos en este campo: \`SKILL.md\` (empieza con un frontmatter con \`name\` y una \`description\` de una línea) para el próximo agente, y \`README.html\`, una página autónoma que pueda leer una persona, siguiendo la guía de ${AGENT_BRAND.displayName} \`skill-readme\` (\`busabase_guide\` por MCP, o \`${AGENT_BRAND.cliPackage} guide skill-readme\`). Si el campo ya tiene archivos, mejóralos en vez de empezar de cero. Enséñame el esquema antes de guardar.`,
      pt: (t) =>
        `${t}\n\nEscreva a skill deste registro. Leia os outros campos do registro e o que eles vinculam, e descubra como este trabalho específico é feito aqui: o que é entregue e onde fica, os passos em ordem e se cada um é feito por uma pessoa ou por um agente, como saber que está certo, como manter funcionando e o que não pode ser mexido. Pergunte-me o que não encontrar em vez de supor e marque o que ainda não se sabe. Nunca escreva senhas ou chaves.\n\nSalve dois arquivos neste campo: \`SKILL.md\` (comece com um frontmatter com \`name\` e uma \`description\` de uma linha) para o próximo agente, e \`README.html\`, uma página independente que uma pessoa possa ler, seguindo o guia do ${AGENT_BRAND.displayName} \`skill-readme\` (\`busabase_guide\` via MCP, ou \`${AGENT_BRAND.cliPackage} guide skill-readme\`). Se o campo já tiver arquivos, melhore-os em vez de recomeçar. Mostre-me o esboço antes de salvar.`,
      vi: (t) =>
        `${t}\n\nHãy viết kỹ năng cho bản ghi này. Đọc các trường khác của bản ghi và những gì chúng liên kết tới, rồi tìm hiểu công việc cụ thể này được làm thế nào: bàn giao cái gì và nằm ở đâu, các bước theo thứ tự và mỗi bước do người hay tác nhân làm, làm sao biết là đã đúng, vận hành về sau ra sao, và những gì không được động vào. Điều gì không tìm thấy thì hỏi tôi, đừng đoán, và ghi rõ những gì còn chưa biết. Tuyệt đối không ghi mật khẩu hay khóa.\n\nLưu hai tệp vào trường này: \`SKILL.md\` (mở đầu bằng frontmatter có \`name\` và \`description\` một dòng) cho tác nhân tiếp theo, và \`README.html\`, một trang độc lập cho người đọc, theo hướng dẫn \`skill-readme\` của ${AGENT_BRAND.displayName} (\`busabase_guide\` qua MCP, hoặc \`${AGENT_BRAND.cliPackage} guide skill-readme\`). Nếu trường đã có tệp thì cải thiện chúng thay vì làm lại từ đầu. Cho tôi xem dàn ý trước khi lưu.`,
      fr: (t) =>
        `${t}\n\nÉcrivez la compétence de cet enregistrement. Lisez ses autres champs et ce qu'ils relient, puis déterminez comment ce travail précis se fait ici : ce qui est livré et où cela se trouve, les étapes dans l'ordre et si chacune revient à une personne ou à un agent, comment vérifier que c'est bien fait, comment le maintenir, et ce qu'il ne faut pas toucher. Posez-moi les questions dont vous ne trouvez pas la réponse au lieu de deviner, et signalez ce qui reste inconnu. N'y écrivez jamais de mot de passe ni de clé.\n\nEnregistrez deux fichiers dans ce champ : \`SKILL.md\` (avec en tête un frontmatter contenant \`name\` et une \`description\` d'une ligne) pour le prochain agent, et \`README.html\`, une page autonome lisible par une personne, en suivant le guide ${AGENT_BRAND.displayName} \`skill-readme\` (\`busabase_guide\` via MCP, ou \`${AGENT_BRAND.cliPackage} guide skill-readme\`). Si le champ contient déjà des fichiers, améliorez-les plutôt que de tout reprendre. Montrez-moi le plan avant d'enregistrer.`,
      de: (t) =>
        `${t}\n\nSchreiben Sie den Skill für diesen Datensatz. Lesen Sie die anderen Felder des Datensatzes und was sie verknüpfen, und finden Sie heraus, wie genau diese Aufgabe hier erledigt wird: was geliefert wird und wo es liegt, die Schritte der Reihe nach und ob ein Mensch oder ein Agent sie ausführt, woran man erkennt, dass es richtig ist, wie es weiter betrieben wird und was nicht angefasst werden darf. Fragen Sie mich, wenn Sie etwas nicht finden, statt zu raten, und kennzeichnen Sie, was noch offen ist. Schreiben Sie niemals Passwörter oder Schlüssel hinein.\n\nSpeichern Sie zwei Dateien in diesem Feld: \`SKILL.md\` (mit Frontmatter aus \`name\` und einer einzeiligen \`description\` am Anfang) für den nächsten Agenten und \`README.html\`, eine eigenständige Seite für Menschen, nach dem ${AGENT_BRAND.displayName}-Leitfaden \`skill-readme\` (\`busabase_guide\` über MCP oder \`${AGENT_BRAND.cliPackage} guide skill-readme\`). Enthält das Feld schon Dateien, verbessern Sie sie, statt neu anzufangen. Zeigen Sie mir die Gliederung, bevor Sie speichern.`,
    },
  },
];

/** Scenarios for a single RECORD, opened from the record detail view. */
const RECORD_SCENARIOS: PromptDef[] = [
  {
    // First on purpose: "get this record into the agent's head, then I'll say
    // what I want" is the most common thing people do from a record.
    key: "record-read",
    intent: "read-only",
    label: {
      en: "Read this record",
      "zh-CN": "读取这条记录",
      "zh-TW": "讀取這筆記錄",
      ja: "このレコードを読む",
      ko: "이 레코드 읽기",
      es: "Leer este registro",
      pt: "Ler este registro",
      vi: "Đọc bản ghi này",
      fr: "Lire cet enregistrement",
      de: "Diesen Datensatz lesen",
    },
    outcome: {
      en: "A short summary of this record, then the agent waits for what's next.",
      "zh-CN": "简要总结这条记录的内容，然后等你下一步吩咐。",
      "zh-TW": "簡要總結這筆記錄的內容，然後等你下一步吩咐。",
      ja: "このレコードの簡単な要約。そのあと次の指示を待ちます。",
      ko: "이 레코드의 짧은 요약. 그다음 요청을 기다립니다.",
      es: "Un breve resumen de este registro; luego el agente espera tu siguiente paso.",
      pt: "Um breve resumo deste registro; depois o agente aguarda o próximo passo.",
      vi: "Tóm tắt ngắn bản ghi này, rồi Agent chờ yêu cầu tiếp theo của bạn.",
      fr: "Un bref résumé de cet enregistrement, puis l'agent attend la suite.",
      de: "Eine kurze Zusammenfassung dieses Datensatzes; dann wartet der Agent auf Sie.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead every field of this one record, including its relations and attachments — and nothing else in the table. Summarize what it says in a few lines, then wait for what I want to do with it next. Read-only; don't change anything.`,
      "zh-CN": (t) =>
        `${t}\n\n请读取这一条记录的所有字段，包括它的关联和附件——表里的其他内容一律不用读。用几句话概括它说了什么，然后等我告诉你接下来要拿它做什么。只读，不要改动任何数据。`,
      "zh-TW": (t) =>
        `${t}\n\n請讀取這一筆記錄的所有欄位，包括它的關聯和附件——表裡的其他內容一律不用讀。用幾句話概括它說了什麼，然後等我告訴你接下來要拿它做什麼。唯讀，不要改動任何資料。`,
      ja: (t) =>
        `${t}\n\nこの 1 件のレコードについて、リレーションと添付ファイルを含むすべてのフィールドを読んでください（テーブルの他の部分は読まなくて構いません）。内容を数行で要約し、次に何をしたいか私が伝えるまで待ってください。読み取り専用——何も変更しないでください。`,
      ko: (t) =>
        `${t}\n\n이 레코드 하나의 모든 필드를 관계와 첨부 파일까지 포함해 읽어 주세요. 테이블의 다른 내용은 읽지 않아도 됩니다. 무엇이 담겨 있는지 몇 줄로 요약한 다음, 제가 이걸로 무엇을 할지 말할 때까지 기다려 주세요. 읽기 전용이므로 아무것도 변경하지 마세요.`,
      es: (t) =>
        `${t}\n\nLee todos los campos de este único registro, incluidas sus relaciones y adjuntos, y nada más de la tabla. Resume en pocas líneas lo que dice y luego espera a que te diga qué quiero hacer con él. Solo lectura; no cambies nada.`,
      pt: (t) =>
        `${t}\n\nLeia todos os campos deste único registro, incluindo suas relações e anexos — e nada mais da tabela. Resuma em poucas linhas o que ele diz e depois espere eu dizer o que quero fazer com ele. Somente leitura; não altere nada.`,
      vi: (t) =>
        `${t}\n\nHãy đọc mọi trường của riêng bản ghi này, kể cả các liên kết và tệp đính kèm — không cần đọc gì khác trong bảng. Tóm tắt nội dung của nó trong vài dòng, rồi chờ tôi nói muốn làm gì tiếp với nó. Chỉ đọc; đừng thay đổi gì.`,
      fr: (t) =>
        `${t}\n\nLisez tous les champs de ce seul enregistrement, y compris ses relations et ses pièces jointes — et rien d'autre dans la table. Résumez en quelques lignes ce qu'il contient, puis attendez que je vous dise ce que je veux en faire. Lecture seule ; ne modifiez rien.`,
      de: (t) =>
        `${t}\n\nLesen Sie alle Felder dieses einen Datensatzes, einschließlich seiner Verknüpfungen und Anhänge – und sonst nichts aus der Tabelle. Fassen Sie in wenigen Zeilen zusammen, was er enthält, und warten Sie dann, bis ich sage, was ich damit tun möchte. Nur lesend; ändern Sie nichts.`,
    },
  },
  {
    key: "record-complete",
    label: {
      en: "Complete this record",
      "zh-CN": "补全这条记录",
      "zh-TW": "補全這筆記錄",
      ja: "このレコードを補完",
      ko: "이 레코드 채우기",
      es: "Completar este registro",
      pt: "Completar este registro",
      vi: "Hoàn thiện bản ghi này",
      fr: "Compléter cet enregistrement",
      de: "Diesen Datensatz vervollständigen",
    },
    outcome: {
      en: "Missing fields filled in, each with its source; guesses are left blank.",
      "zh-CN": "补上缺的字段并注明来源，拿不准的留空。",
      "zh-TW": "補上缺的欄位並註明來源，拿不準的留空。",
      ja: "足りないフィールドを根拠付きで補完。推測になるものは空欄のまま。",
      ko: "빠진 필드를 출처와 함께 채우고, 추측해야 하는 것은 비워 둡니다.",
      es: "Los campos que faltan rellenados con su origen; lo dudoso queda en blanco.",
      pt: "Os campos que faltam preenchidos com a origem; o que seria chute fica em branco.",
      vi: "Các trường còn thiếu được điền kèm nguồn; chỗ phải đoán sẽ để trống.",
      fr: "Les champs manquants remplis, sources à l'appui ; l'incertain reste vide.",
      de: "Fehlende Felder ergänzt, jeweils mit Quelle; Unsicheres bleibt leer.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead every field on this record and the base's field schema. Fill in what's missing or clearly incomplete, using the record's existing content and anything I give you next. Say where each new value came from, and leave anything you'd have to guess at empty.`,
      "zh-CN": (t) =>
        `${t}\n\n请读这条记录的每一个字段以及这张表的字段结构，把缺失或明显没写完的地方补上——依据是这条记录已有的内容，以及我接下来给你的信息。每个新填的值都说明来源；需要靠猜的就留空。`,
      "zh-TW": (t) =>
        `${t}\n\n請讀這筆記錄的每一個欄位以及這張表的欄位結構，把缺失或明顯沒寫完的地方補上——依據是這筆記錄已有的內容，以及我接下來給你的資訊。每個新填的值都說明來源；需要靠猜的就留空。`,
      ja: (t) =>
        `${t}\n\nこのレコードの全フィールドとベースのフィールド構成を読んでください。既存の内容と、私が次に渡す情報をもとに、欠けている・明らかに書きかけの箇所を埋めてください。各値の根拠を示し、推測が必要なものは空のままにしてください。`,
      ko: (t) =>
        `${t}\n\n이 레코드의 모든 필드와 베이스의 필드 구성을 읽어 주세요. 레코드에 이미 있는 내용과 제가 이어서 드리는 정보를 바탕으로 빠졌거나 분명히 덜 채워진 부분을 채워 주세요. 새로 넣은 값마다 출처를 알려 주시고, 추측해야 하는 것은 비워 두세요.`,
      es: (t) =>
        `${t}\n\nLee todos los campos de este registro y el esquema de campos de la Base. Rellena lo que falte o esté claramente incompleto, usando el contenido existente del registro y lo que te dé a continuación. Indica de dónde salió cada valor nuevo y deja vacío todo lo que tuvieras que adivinar.`,
      pt: (t) =>
        `${t}\n\nLeia todos os campos deste registro e o esquema de campos da Base. Preencha o que estiver faltando ou claramente incompleto, usando o conteúdo já existente no registro e o que eu passar em seguida. Diga de onde veio cada valor novo e deixe vazio tudo o que você teria de adivinhar.`,
      vi: (t) =>
        `${t}\n\nHãy đọc mọi trường của bản ghi này và cấu trúc trường của cơ sở dữ liệu. Điền những phần còn thiếu hoặc rõ ràng chưa đầy đủ, dựa trên nội dung sẵn có của bản ghi và những gì tôi đưa tiếp theo. Cho biết mỗi giá trị mới lấy từ đâu, và để trống mọi thứ mà bạn buộc phải đoán.`,
      fr: (t) =>
        `${t}\n\nLisez tous les champs de cet enregistrement et le schéma des champs de la Base. Renseignez ce qui manque ou est clairement incomplet, en vous appuyant sur le contenu existant de l'enregistrement et sur ce que je vous donnerai ensuite. Indiquez d'où vient chaque nouvelle valeur et laissez vide tout ce que vous devriez deviner.`,
      de: (t) =>
        `${t}\n\nLesen Sie alle Felder dieses Datensatzes und das Feldschema der Base. Ergänzen Sie, was fehlt oder offensichtlich unvollständig ist, anhand des vorhandenen Inhalts des Datensatzes und dessen, was ich Ihnen als Nächstes gebe. Nennen Sie zu jedem neuen Wert die Quelle und lassen Sie alles leer, was Sie raten müssten.`,
    },
  },
  {
    key: "record-rewrite",
    label: {
      en: "Rewrite this record's content",
      "zh-CN": "改写这条记录的内容",
      "zh-TW": "改寫這筆記錄的內容",
      ja: "このレコードの内容を書き直す",
      ko: "이 레코드의 내용 다시 쓰기",
      es: "Reescribir el contenido de este registro",
      pt: "Reescrever o conteúdo deste registro",
      vi: "Viết lại nội dung bản ghi này",
      fr: "Réécrire le contenu de cet enregistrement",
      de: "Den Inhalt dieses Datensatzes umschreiben",
    },
    outcome: {
      en: "The record's text rewritten in the style you pick, with the facts unchanged.",
      "zh-CN": "按你选的风格改写这条记录的文字，事实不变。",
      "zh-TW": "按你選的風格改寫這筆記錄的文字，事實不變。",
      ja: "選んだスタイルでレコードの文章を書き直し。事実は変えません。",
      ko: "고른 스타일로 레코드의 글을 다시 씁니다. 사실은 그대로.",
      es: "El texto del registro reescrito con el estilo que elijas, sin tocar los hechos.",
      pt: "O texto do registro reescrito no estilo que escolher, sem mudar os fatos.",
      vi: "Phần chữ của bản ghi được viết lại theo phong cách bạn chọn, giữ nguyên sự thật.",
      fr: "Le texte de l'enregistrement réécrit dans le style choisi, faits inchangés.",
      de: "Die Texte des Datensatzes im gewählten Stil umgeschrieben, Fakten unverändert.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRewrite the text fields on this record the way I describe next — tone, length, or structure. Direction: {{slot:Style|more concise|more concise,more formal,friendlier,more detailed}}. Keep the facts identical; if you think a fact is wrong, say so instead of silently changing it.`,
      "zh-CN": (t) =>
        `${t}\n\n请按我接下来的要求改写这条记录的文本字段——语气、长度或结构。方向：{{slot:风格|更简洁|更简洁,更正式,更亲切,更详细}}。事实内容必须保持不变；如果你觉得某个事实有问题，说出来，不要悄悄改掉。`,
      "zh-TW": (t) =>
        `${t}\n\n請按我接下來的要求改寫這筆記錄的文字欄位——語氣、長度或結構。方向：{{slot:風格|更簡潔|更簡潔,更正式,更親切,更詳細}}。事實內容必須保持不變；如果你覺得某個事實有問題，說出來，不要悄悄改掉。`,
      ja: (t) =>
        `${t}\n\nこのレコードのテキストフィールドを、次に伝える要件（トーン・長さ・構成）に沿って書き直してください。方向性：{{slot:スタイル|より簡潔に|より簡潔に,よりフォーマルに,より親しみやすく,より詳しく}}。事実関係は変えないこと。事実がおかしいと思ったら、黙って直さずに指摘してください。`,
      ko: (t) =>
        `${t}\n\n이 레코드의 텍스트 필드를 제가 이어서 설명하는 대로(어조, 길이, 구조) 다시 써 주세요. 방향: {{slot:스타일|더 간결하게|더 간결하게,더 격식 있게,더 친근하게,더 자세하게}}. 사실 관계는 그대로 유지하세요. 사실이 틀렸다고 생각되면 몰래 고치지 말고 알려 주세요.`,
      es: (t) =>
        `${t}\n\nReescribe los campos de texto de este registro como te describa a continuación: tono, longitud o estructura. Dirección: {{slot:Estilo|más conciso|más conciso,más formal,más cercano,más detallado}}. Mantén los hechos idénticos; si crees que algún dato es incorrecto, dilo en lugar de cambiarlo en silencio.`,
      pt: (t) =>
        `${t}\n\nReescreva os campos de texto deste registro do jeito que eu descrever em seguida — tom, tamanho ou estrutura. Direção: {{slot:Estilo|mais conciso|mais conciso,mais formal,mais amigável,mais detalhado}}. Mantenha os fatos idênticos; se achar que algum fato está errado, diga isso em vez de alterá-lo em silêncio.`,
      vi: (t) =>
        `${t}\n\nHãy viết lại các trường văn bản của bản ghi này theo cách tôi mô tả tiếp theo — giọng điệu, độ dài hoặc cấu trúc. Hướng: {{slot:Phong cách|ngắn gọn hơn|ngắn gọn hơn,trang trọng hơn,thân thiện hơn,chi tiết hơn}}. Giữ nguyên các dữ kiện; nếu bạn nghĩ một dữ kiện sai, hãy nói ra thay vì âm thầm sửa.`,
      fr: (t) =>
        `${t}\n\nRéécrivez les champs texte de cet enregistrement comme je le décrirai ensuite — ton, longueur ou structure. Orientation : {{slot:Style|plus concis|plus concis,plus formel,plus chaleureux,plus détaillé}}. Conservez les faits à l'identique ; si vous pensez qu'un fait est erroné, dites-le au lieu de le changer discrètement.`,
      de: (t) =>
        `${t}\n\nSchreiben Sie die Textfelder dieses Datensatzes so um, wie ich es als Nächstes beschreibe – Ton, Länge oder Struktur. Richtung: {{slot:Stil|knapper|knapper,förmlicher,freundlicher,ausführlicher}}. Die Fakten müssen identisch bleiben; wenn Sie glauben, dass ein Fakt falsch ist, sagen Sie es, statt ihn stillschweigend zu ändern.`,
    },
  },
  {
    key: "record-explain",
    intent: "read-only",
    label: {
      en: "Explain this record to me",
      "zh-CN": "给我讲讲这条记录",
      "zh-TW": "給我講講這筆記錄",
      ja: "このレコードを説明して",
      ko: "이 레코드 설명 듣기",
      es: "Explicarme este registro",
      pt: "Explicar este registro para mim",
      vi: "Giải thích bản ghi này cho tôi",
      fr: "M'expliquer cet enregistrement",
      de: "Mir diesen Datensatz erklären",
    },
    outcome: {
      en: "What this record is, what changed lately and why, and anything inconsistent.",
      "zh-CN": "这条记录代表什么、最近改了什么及原因，以及不一致之处。",
      "zh-TW": "這筆記錄代表什麼、最近改了什麼及原因，以及不一致之處。",
      ja: "このレコードが何か、最近の変更とその理由、矛盾している点。",
      ko: "이 레코드가 무엇인지, 최근 무엇이 왜 바뀌었는지, 맞지 않는 부분.",
      es: "Qué representa este registro, qué cambió hace poco y por qué, y qué no cuadra.",
      pt: "O que este registro representa, o que mudou e por quê, e o que não bate.",
      vi: "Bản ghi này là gì, gần đây đổi gì và vì sao, và chỗ nào không khớp.",
      fr: "Ce que représente cet enregistrement, ses derniers changements et ce qui cloche.",
      de: "Was dieser Datensatz ist, was sich zuletzt warum geändert hat und was nicht passt.",
    },
    body: {
      en: (t) =>
        `${t}\n\nRead this record and its change history, then explain it to me in plain language: what it represents, what changed most recently and why, and anything inconsistent with the rest of the table. Read-only — don't modify it.`,
      "zh-CN": (t) =>
        `${t}\n\n请读这条记录以及它的变更历史，然后用大白话讲给我听：它代表什么、最近改了什么、为什么改，以及有没有和表里其他记录不一致的地方。只读——不要改动它。`,
      "zh-TW": (t) =>
        `${t}\n\n請讀這筆記錄以及它的變更歷史，然後用白話講給我聽：它代表什麼、最近改了什麼、為什麼改，以及有沒有和表裡其他記錄不一致的地方。唯讀——不要改動它。`,
      ja: (t) =>
        `${t}\n\nこのレコードと変更履歴を読み、平易な言葉で説明してください：何を表しているか、直近で何がなぜ変わったか、テーブル内の他のレコードと食い違う点はないか。読み取り専用——変更しないでください。`,
      ko: (t) =>
        `${t}\n\n이 레코드와 변경 이력을 읽고 쉬운 말로 설명해 주세요. 무엇을 나타내는지, 가장 최근에 무엇이 왜 바뀌었는지, 테이블의 나머지와 맞지 않는 부분이 있는지 알려 주세요. 읽기 전용이므로 수정하지 마세요.`,
      es: (t) =>
        `${t}\n\nLee este registro y su historial de cambios y luego explícamelo con palabras sencillas: qué representa, qué cambió más recientemente y por qué, y cualquier cosa que no encaje con el resto de la tabla. Solo lectura: no lo modifiques.`,
      pt: (t) =>
        `${t}\n\nLeia este registro e o histórico de alterações dele e depois explique para mim em linguagem simples: o que ele representa, o que mudou mais recentemente e por quê, e qualquer coisa incoerente com o resto da tabela. Somente leitura — não o modifique.`,
      vi: (t) =>
        `${t}\n\nHãy đọc bản ghi này và lịch sử thay đổi của nó, rồi giải thích cho tôi bằng lời dễ hiểu: nó đại diện cho điều gì, gần đây thay đổi gì và vì sao, và có điều gì không nhất quán với phần còn lại của bảng. Chỉ đọc — đừng sửa nó.`,
      fr: (t) =>
        `${t}\n\nLisez cet enregistrement et son historique de modifications, puis expliquez-le-moi en langage simple : ce qu'il représente, ce qui a changé le plus récemment et pourquoi, et tout ce qui est incohérent avec le reste de la table. Lecture seule — ne le modifiez pas.`,
      de: (t) =>
        `${t}\n\nLesen Sie diesen Datensatz und seinen Änderungsverlauf und erklären Sie ihn mir dann in einfachen Worten: was er darstellt, was sich zuletzt und warum geändert hat und was nicht zum Rest der Tabelle passt. Nur lesend – ändern Sie ihn nicht.`,
    },
  },
];

// ── Custom scenario prompts (Feature 3) ─────────────────────────────────────────

/** Every locale `PromptDef.label`/`.body` are keyed on — derived from an
 * already-exhaustive `Record<CoreLocale, …>` above instead of a second
 * hardcoded locale list that could drift from it. */
const CORE_LOCALES = Object.keys(TARGET_LINE) as CoreLocale[];

/**
 * How a custom prompt refers to its node inside a sentence: the node's name,
 * quoted the way `TARGET_LINE` quotes it for the same locale.
 */
const NODE_NAME_REFERENCE: Record<CoreLocale, (name: string) => string> = {
  en: (name) => `"${name}"`,
  "zh-CN": (name) => `「${name}」`,
  "zh-TW": (name) => `「${name}」`,
  ja: (name) => `「${name}」`,
  ko: (name) => `"${name}"`,
  es: (name) => `«${name}»`,
  pt: (name) => `“${name}”`,
  vi: (name) => `“${name}”`,
  fr: (name) => `« ${name} »`,
  de: (name) => `„${name}“`,
};

/** A line that is nothing but the retired placeholder, optionally closed by a full stop. */
const PLACEHOLDER_LINE = /^[ \t]*\{target\}[ \t]*[.。．]?[ \t]*$/;

/**
 * Drop every line that is only the retired `{target}` placeholder, together
 * with the blank line it leaves behind. Prompts written before the target line
 * became fixed open with exactly that line (it was the editor's starting text
 * and what every guide told authors to write), and the target is now added
 * ahead of the body anyway — keeping the line would name the node twice.
 *
 * Exported so the editor can show an existing prompt without the placeholder:
 * authors no longer place the target, so it should not appear in their draft.
 */
export const stripTargetPlaceholderLines = (body: string): string => {
  const lines = body.split("\n");
  const kept: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (PLACEHOLDER_LINE.test(lines[index] as string)) {
      const previousIsBlank = kept.length === 0 || !(kept[kept.length - 1] as string).trim();
      if (previousIsBlank && !(lines[index + 1] ?? "x").trim()) index += 1;
      continue;
    }
    kept.push(lines[index] as string);
  }
  return kept.join("\n").trim();
};

/**
 * Adapt one validated custom prompt (`CustomPromptDef` — iString label/body)
 * into the same `PromptDef` shape the curated `SCENARIOS_BY_TYPE` arrays use, so
 * it flows through the exact `buildCuratedPrompt` assembly below unchanged.
 * `iStringParse` resolves each locale once, with the same fallback behavior
 * already used for Base field names.
 *
 * **The target line is fixed, not authored.** It is the one part of a prompt
 * that is load-bearing rather than stylistic: a prompt that does not name its
 * node is one the agent has to guess the target of. So every custom prompt
 * opens with the same target sentence a curated prompt does, as its own first
 * paragraph, and the author writes only the task. Bodies saved while authors
 * still placed `{target}` themselves keep working: a line that is only the
 * placeholder is dropped (see `stripTargetPlaceholderLines`), and one used
 * inside a sentence reads as the node's quoted name — the full target sentence,
 * with its ids, is already the paragraph above.
 */
const customPromptDefToPromptDef = (custom: CustomPromptDef, nodeName: string): PromptDef => {
  const label = Object.fromEntries(
    CORE_LOCALES.map((locale) => [locale, iStringParse(custom.label, locale)]),
  ) as Record<CoreLocale, string>;
  const body = Object.fromEntries(
    CORE_LOCALES.map((locale) => {
      const reference = NODE_NAME_REFERENCE[locale](nodeName);
      // A function replacer, so a node named e.g. `Budget $$` is inserted
      // literally instead of being read as a `$` replacement pattern.
      const task = stripTargetPlaceholderLines(iStringParse(custom.body, locale)).replaceAll(
        "{target}",
        () => reference,
      );
      return [locale, (target: string) => (task ? `${target}\n\n${task}` : target)];
    }),
  ) as Record<CoreLocale, (target: string) => string>;
  return { key: custom.key, intent: custom.intent, label, body };
};

/**
 * Read this node's custom `agentPrompts` (written by `busabase-cli nodes
 * set-agent-prompts` or a direct API call) and, when present and valid, return
 * them as `PromptDef`s appended after `SCENARIOS_BY_TYPE[nodeType]` for the
 * whole-node dialog (§7.3).
 *
 * Returns `undefined` — "fall through to the node type's default scenarios" —
 * when the key is absent, an empty array, or fails `.safeParse`. That last
 * case is the safety net §10's failure matrix requires: corrupt jsonb (a
 * manual edit, or a write that bypassed the CLI's own validation) must never
 * crash the dialog or render garbage; it simply leaves the built-in scenarios
 * as the complete scenario tier.
 */
const readCustomAgentPrompts = (
  customPrompts: CustomAgentPrompts | undefined,
  nodeName: string,
): PromptDef[] | undefined => {
  if (!Array.isArray(customPrompts) || customPrompts.length === 0) return undefined;
  // Validated a second time on purpose. The server parses what it stores, but
  // this helper is also reached from tests and from hosts that build a context
  // by hand, and §10's failure matrix wants a bad list to degrade to the type
  // defaults rather than render garbage — wherever it came from.
  const parsed = customAgentPromptsSchema.safeParse(customPrompts);
  if (!parsed.success) return undefined;
  return parsed.data.map((custom) => customPromptDefToPromptDef(custom, nodeName));
};

// ── Assembly ──────────────────────────────────────────────────────────────────

/**
 * Build every prompt available for one node, already localized and interpolated.
 * Returns both tiers; the dialog renders them as consecutive sidebar sections.
 */
/**
 * Render one `PromptDef` into the finished, copy-pasteable prompt.
 *
 * Module-level rather than a closure inside `buildNodeAgentPrompts` because
 * `buildCreateNodePrompts` needs exactly the same rendering — same target-line
 * injection, same approval/reply footer — for prompts whose target is a place
 * to create in rather than a node to act on.
 */
const buildCuratedPrompt = (
  prompt: PromptDef,
  locale: CoreLocale,
  target: string,
  tier: PromptTier,
  group: string,
  source: NodePromptSource = tier === "scenario" ? "built-in-scenario" : "capability",
  reply: string = REPLY_LANGUAGE[locale],
): NodePrompt => {
  const intent = prompt.intent ?? "change";
  const footer = intent === "read-only" ? reply : `${MERGE_POLICY[locale]} ${reply}`;
  const template = `${prompt.body[locale](target)}\n\n${footer}`;
  const outcome = prompt.outcome?.[locale];

  return {
    key: source === "custom-scenario" ? `custom:${prompt.key}` : prompt.key,
    tier,
    source,
    ...(source === "custom-scenario" ? { customKey: prompt.key } : {}),
    label: prompt.label[locale],
    group,
    // Defaults filled in: playbooks, mobile and every other reader of `body`
    // must never see raw `{{slot:` syntax.
    body: fillPromptSlots(template),
    ...(hasPromptSlots(template) ? { bodyTemplate: template } : {}),
    target,
    footer,
    intent,
    ...(outcome ? { outcome } : {}),
  };
};

export function buildNodeAgentPrompts(
  context: NodePromptContext,
  locale: CoreLocale,
  messages: CoreI18nMessages,
  options: NodeAgentPromptsOptions = {},
): { scenarios: NodePrompt[]; capabilities: NodePrompt[] } {
  const reply = options.replyLanguage === "user" ? REPLY_IN_USERS_LANGUAGE : REPLY_LANGUAGE[locale];
  const definition = getNodeType(context.nodeType);
  const typeLabel = definition?.label ?? context.nodeType;
  const scope = context.scope ?? { kind: "node" };
  const target = TARGET_LINE[locale](context, typeLabel) + scopeLine(locale, scope);
  const groupLabels = GROUP_LABELS[locale];

  const isSkillCell = scope.kind === "cell" && scope.fieldType === "skill";
  const SCENARIOS_BY_SCOPE: Partial<Record<NodePromptScope["kind"], PromptDef[]>> = {
    field: FIELD_SCENARIOS,
    record: RECORD_SCENARIOS,
    cell: isSkillCell ? SKILL_CELL_SCENARIOS : CELL_SCENARIOS,
  };
  // Custom scenario prompts (§7.3) are authored per NODE and are appended after
  // the whole-node dialog's built-in scenario tier. A field/record/cell-scoped dialog
  // always uses its own narrower, scope-specific set above, same as before this
  // feature existed. A node's custom prompts have no opinion about "just this
  // column" or "just this record".
  //
  // A `skill` cell is the exception, because its custom prompts are not the
  // node's: they are the column's own (`bases.getFieldAgentPrompts`), written for
  // exactly this kind of cell, and the target line says which record it is.
  const builtInScenarioDefs =
    scope.kind === "node"
      ? (SCENARIOS_BY_TYPE[context.nodeType] ?? [])
      : (SCENARIOS_BY_SCOPE[scope.kind] ?? SCENARIOS_BY_TYPE[context.nodeType] ?? []);
  const customScenarioDefs =
    scope.kind === "node" || isSkillCell
      ? (readCustomAgentPrompts(context.customPrompts, context.nodeName) ?? [])
      : [];

  const scenarios = [
    ...builtInScenarioDefs.map((scenario) =>
      buildCuratedPrompt(
        scenario,
        locale,
        target,
        "scenario",
        groupLabels.content,
        undefined,
        reply,
      ),
    ),
    ...customScenarioDefs.map((scenario) =>
      buildCuratedPrompt(
        scenario,
        locale,
        target,
        "scenario",
        groupLabels.content,
        "custom-scenario",
        reply,
      ),
    ),
  ];

  // A record is an example for the Base-wide layout. Never attach the row-only
  // editing instruction to a prompt that changes shared presentation.
  if (context.nodeType === "base" && (scope.kind === "node" || scope.kind === "record")) {
    const targetBase = TARGET_LINE[locale](context, typeLabel);
    const example = scope.kind === "record" ? ` (recordId: ${scope.recordId})` : "";
    const footer = `${MERGE_POLICY[locale]} ${reply}`;
    const instruction = `${messages.recordView.layoutPrompt} (record_layout_list, record_layout_change_request)`;
    scenarios.splice(builtInScenarioDefs.length, 0, {
      key: "base-record-layout",
      tier: "scenario",
      source: "built-in-scenario",
      label: messages.recordView.layoutDesign,
      group: groupLabels.content,
      target: targetBase,
      body: [targetBase, instruction + example, footer].join("\n\n"),
      footer,
      guide: nodeGuide({ ...context, scope: { kind: "node" } }, locale),
      intent: "change",
    });
  }

  // Type-specific operations first, then the generic node_* tree ops every type has.
  // A narrowed dialog drops the node-tree operations entirely (moving or renaming
  // the whole Base is not a thing you do "to this column") and keeps only what can
  // actually act on the scoped target:
  //   field  → the column itself, plus the record ops that write values into it
  //   record → the record ops
  //   cell   → updating a value is the ONLY operation that fits; creating or
  //            deleting a record is a different scope wearing the same word.
  const scopeAllows: Partial<Record<NodePromptScope["kind"], (kind: string) => boolean>> = {
    field: (kind) => groupOf(kind) === "field" || groupOf(kind) === "record",
    record: (kind) => groupOf(kind) === "record",
    cell: (kind) => kind === "record_update",
  };
  const allows = scopeAllows[scope.kind];
  const kinds = [
    ...(definition?.operations ?? []).map((operation) => operation.kind),
    ...(allows ? [] : GENERIC_NODE_OPERATION_KINDS),
  ].filter((kind) => !allows || allows(kind));

  const curatedContentPrompts =
    scope.kind === "node" ? (CONTENT_PROMPTS_BY_TYPE[context.nodeType] ?? []) : [];
  const capabilities: NodePrompt[] = [
    ...curatedContentPrompts.map((prompt) =>
      buildCuratedPrompt(
        prompt,
        locale,
        target,
        "capability",
        groupLabels.content,
        undefined,
        reply,
      ),
    ),
    ...kinds.map((kind): NodePrompt => {
      const labelKey = operationLabelKeys[kind as keyof typeof operationLabelKeys];
      // A plugin type's operation may not have an i18n entry yet — fall back to the
      // registry's own English label rather than rendering an empty row.
      const opLabel =
        (labelKey ? messages.operation[labelKey] : undefined) ??
        definition?.operations.find((operation) => operation.kind === kind)?.label ??
        kind;
      const group = groupOf(kind);
      const footer = `${MERGE_POLICY[locale]} ${reply}`;
      return {
        key: kind,
        tier: "capability",
        source: "capability",
        label: opLabel,
        group: groupLabels[group],
        body: `${CAPABILITY_TEMPLATE[locale](target, opLabel)}\n\n${footer}`,
        target,
        footer,
        intent: "change",
      };
    }),
  ];

  // Stable, readable ordering: group by bucket in GROUP_ORDER, preserving each
  // bucket's registry order inside it.
  const rank = new Map(GROUP_ORDER.map((key, index) => [groupLabels[key], index]));
  capabilities.sort(
    (a, b) => (rank.get(a.group) ?? GROUP_ORDER.length) - (rank.get(b.group) ?? GROUP_ORDER.length),
  );

  const nodeTarget = {
    nodeId: context.nodeId,
    nodeName: context.nodeName,
    nodeType: context.nodeType,
  };
  const guide = nodeGuide(context, locale);
  // A prompt that already has a guide is about something wider than the dialog's scope.
  const withTarget = (prompt: NodePrompt): NodePrompt => ({ guide, ...prompt, nodeTarget });
  return {
    scenarios: scenarios.map(withTarget),
    capabilities: capabilities.map(withTarget),
  };
}

// ── Create prompts ────────────────────────────────────────────────────────────
//
// The other half of the New-item modal: instead of filling the form yourself,
// copy a prompt (or hand it straight to an agent) and let the agent create the
// thing. Deliberately built on the same `PromptDef` machinery as the per-node
// prompts — the only thing that differs is the target line, which names a place
// to create *in* rather than a node to act *on*. Everything downstream (the
// approval footer, the reply-language footer, `AgentPromptsView`) is shared.

/** Where the new item should go. No node exists yet, so there is no `nodeId`. */
export interface CreateNodePromptContext {
  spaceId?: string;
  spaceName?: string;
  /** The folder the "+" was clicked on. Absent when creating at the root. */
  parentNodeId?: string;
  parentName?: string;
}

const CREATE_GROUP_LABEL: Record<CoreLocale, string> = {
  en: "Create",
  "zh-CN": "新建",
  "zh-TW": "新建",
  ja: "作成",
  ko: "생성",
  es: "Crear",
  pt: "Criar",
  vi: "Tạo",
  fr: "Créer",
  de: "Erstellen",
};

/**
 * The row label for one creatable type. Carries the verb, matching how the
 * per-node capability tier reads ("Create record", not "Record") — the type
 * name alone next to a "Create" heading reads as a filter, not an action.
 */
const CREATE_ITEM_LABEL: Record<CoreLocale, (typeLabel: string) => string> = {
  en: (typeLabel) => `Create ${typeLabel}`,
  "zh-CN": (typeLabel) => `新建 ${typeLabel}`,
  "zh-TW": (typeLabel) => `新建 ${typeLabel}`,
  ja: (typeLabel) => `${typeLabel} を作成`,
  ko: (typeLabel) => `${typeLabel} 생성`,
  es: (typeLabel) => `Crear ${typeLabel}`,
  pt: (typeLabel) => `Criar ${typeLabel}`,
  vi: (typeLabel) => `Tạo ${typeLabel}`,
  fr: (typeLabel) => `Créer ${typeLabel}`,
  de: (typeLabel) => `${typeLabel} erstellen`,
};

/**
 * Curated, cross-type scenarios — deliberately NOT filtered by whatever type is
 * selected in the form tab. Someone who came here came because they do not yet
 * know what to create; filtering would hide exactly the prompts that span types
 * ("build me a folder structure"), which is the reason to ask an agent at all.
 */
const CREATE_SCENARIOS: PromptDef[] = [
  {
    key: "create-base-for",
    label: {
      en: "A Base to track something",
      "zh-CN": "建个表来跟踪某件事",
      "zh-TW": "建個表來追蹤某件事",
      ja: "何かを管理する Base を作る",
      ko: "무언가를 관리할 베이스",
      es: "Una Base para registrar algo",
      pt: "Uma Base para acompanhar algo",
      vi: "Một cơ sở dữ liệu để theo dõi việc gì đó",
      fr: "Une Base pour suivre quelque chose",
      de: "Eine Base, um etwas zu erfassen",
    },
    outcome: {
      en: "A proposed set of fields; the Base is created only after you approve.",
      "zh-CN": "一份字段设计方案，你确认后才会建表。",
      "zh-TW": "一份欄位設計方案，你確認後才會建表。",
      ja: "フィールド構成の提案。承認後に Base を作成します。",
      ko: "필드 구성 제안. 승인한 뒤에야 베이스를 만듭니다.",
      es: "Una propuesta de campos; la Base se crea solo cuando la apruebes.",
      pt: "Uma proposta de campos; a Base só é criada depois que você aprovar.",
      vi: "Đề xuất các trường; cơ sở dữ liệu chỉ được tạo sau khi bạn duyệt.",
      fr: "Une proposition de champs ; la Base n'est créée qu'après votre accord.",
      de: "Ein Vorschlag für die Felder; die Base wird erst nach Ihrer Freigabe angelegt.",
    },
    body: {
      en: (t) =>
        `${t}\n\nI want a Base to track something — I'll describe it next. Propose the field schema first (field names, types, and why each one), and create it only after I approve the proposal.`,
      "zh-CN": (t) =>
        `${t}\n\n我想要一个表来跟踪某件事——我接下来描述。请先给我字段方案（字段名、类型、每个字段的理由），我确认后再创建。`,
      "zh-TW": (t) =>
        `${t}\n\n我想要一個表來追蹤某件事——我接下來描述。請先給我欄位方案（欄位名、型別、每個欄位的理由），我確認後再建立。`,
      ja: (t) =>
        `${t}\n\n何かを管理するための Base が欲しいです（内容はこの後説明します）。まずフィールド構成（名前・型・各フィールドの理由）を提案し、私が承認してから作成してください。`,
      ko: (t) =>
        `${t}\n\n무언가를 관리할 베이스가 필요해요. 내용은 이어서 설명할게요. 먼저 필드 구성(필드 이름, 유형, 각 필드가 필요한 이유)을 제안하고, 제가 제안을 승인한 뒤에만 만들어 주세요.`,
      es: (t) =>
        `${t}\n\nQuiero una Base para registrar algo; te lo describiré a continuación. Propón primero el esquema de campos (nombres de campo, tipos y el porqué de cada uno) y créala solo después de que yo apruebe la propuesta.`,
      pt: (t) =>
        `${t}\n\nQuero uma Base para acompanhar algo — vou descrever em seguida. Proponha primeiro o esquema de campos (nomes de campo, tipos e o motivo de cada um) e crie-a somente depois que eu aprovar a proposta.`,
      vi: (t) =>
        `${t}\n\nTôi muốn có một cơ sở dữ liệu để theo dõi việc gì đó — tôi sẽ mô tả tiếp theo. Trước tiên hãy đề xuất cấu trúc trường (tên trường, kiểu và lý do cho từng trường), và chỉ tạo sau khi tôi duyệt đề xuất.`,
      fr: (t) =>
        `${t}\n\nJe veux une Base pour suivre quelque chose — je la décrirai ensuite. Proposez d'abord le schéma des champs (noms des champs, types et raison d'être de chacun), et ne la créez qu'après que j'aurai approuvé la proposition.`,
      de: (t) =>
        `${t}\n\nIch möchte eine Base, um etwas zu erfassen – ich beschreibe es als Nächstes. Schlagen Sie zuerst das Feldschema vor (Feldnamen, Typen und wozu jedes Feld dient) und legen Sie sie erst an, nachdem ich den Vorschlag genehmigt habe.`,
    },
  },
  {
    key: "create-base-from-data",
    label: {
      en: "Turn this data into a Base",
      "zh-CN": "把这份数据建成一个表",
      "zh-TW": "把這份資料建成一個表",
      ja: "このデータを Base にする",
      ko: "이 데이터를 베이스로 만들기",
      es: "Convertir estos datos en una Base",
      pt: "Transformar estes dados em uma Base",
      vi: "Biến dữ liệu này thành một cơ sở dữ liệu",
      fr: "Transformer ces données en Base",
      de: "Diese Daten in eine Base verwandeln",
    },
    outcome: {
      en: "A new Base built from your data, with the fields and row count shown first.",
      "zh-CN": "用你的数据建好新表，先给你看字段和读到的行数。",
      "zh-TW": "用你的資料建好新表，先給你看欄位和讀到的列數。",
      ja: "データから新しい Base を作成。先にフィールドと行数を見せます。",
      ko: "데이터로 만든 새 베이스. 먼저 필드와 읽은 행 수를 보여 줍니다.",
      es: "Una Base nueva con tus datos, mostrando antes los campos y cuántas filas leyó.",
      pt: "Uma Base nova com seus dados, mostrando antes os campos e quantas linhas leu.",
      vi: "Cơ sở dữ liệu mới từ dữ liệu của bạn, có cho xem trước các trường và số dòng.",
      fr: "Une nouvelle Base à partir de vos données, champs et nombre de lignes montrés d'abord.",
      de: "Eine neue Base aus Ihren Daten, Felder und Zeilenzahl werden vorher gezeigt.",
    },
    body: {
      en: (t) =>
        `${t}\n\nI'll paste a table (CSV, spreadsheet, or a list). Infer a field schema from it, show me the schema and how many rows you read, then create the Base and import the rows.`,
      "zh-CN": (t) =>
        `${t}\n\n我会粘贴一份表格数据（CSV、电子表格或列表）。请据此推断字段结构，先告诉我字段方案和你读到的行数，然后再创建这个表并导入数据。`,
      "zh-TW": (t) =>
        `${t}\n\n我會貼上一份表格資料（CSV、試算表或清單）。請據此推斷欄位結構，先告訴我欄位方案和你讀到的列數，然後再建立這個表並匯入資料。`,
      ja: (t) =>
        `${t}\n\n表データ（CSV・スプレッドシート・リスト）を貼り付けます。そこからフィールド構成を推測し、構成と読み取った行数を先に提示してから、Base を作成してデータを取り込んでください。`,
      ko: (t) =>
        `${t}\n\n표(CSV, 스프레드시트 또는 목록)를 붙여 넣을게요. 거기서 필드 구성을 추론하고, 구성과 읽은 행 수를 보여 준 다음 베이스를 만들어 행을 가져와 주세요.`,
      es: (t) =>
        `${t}\n\nPegaré una tabla (CSV, hoja de cálculo o una lista). Deduce de ella un esquema de campos, enséñame el esquema y cuántas filas leíste, y luego crea la Base e importa las filas.`,
      pt: (t) =>
        `${t}\n\nVou colar uma tabela (CSV, planilha ou uma lista). Deduza um esquema de campos a partir dela, me mostre o esquema e quantas linhas você leu e depois crie a Base e importe as linhas.`,
      vi: (t) =>
        `${t}\n\nTôi sẽ dán một bảng (CSV, bảng tính hoặc một danh sách). Hãy suy ra cấu trúc trường từ đó, cho tôi xem cấu trúc và số hàng bạn đã đọc, rồi tạo cơ sở dữ liệu và nhập các hàng vào.`,
      fr: (t) =>
        `${t}\n\nJe vais coller un tableau (CSV, feuille de calcul ou liste). Déduisez-en un schéma de champs, montrez-moi le schéma et le nombre de lignes lues, puis créez la Base et importez les lignes.`,
      de: (t) =>
        `${t}\n\nIch füge eine Tabelle ein (CSV, Tabellenkalkulation oder eine Liste). Leiten Sie daraus ein Feldschema ab, zeigen Sie mir das Schema und wie viele Zeilen Sie gelesen haben, und legen Sie dann die Base an und importieren Sie die Zeilen.`,
    },
  },
  {
    key: "create-doc-draft",
    label: {
      en: "A Doc, and draft it for me",
      "zh-CN": "建文档并帮我起草",
      "zh-TW": "建文件並幫我起草",
      ja: "Doc を作って下書きする",
      ko: "문서를 만들고 초안 쓰기",
      es: "Crear un Doc y que lo redactes por mí",
      pt: "Criar um Doc e redigi-lo para mim",
      vi: "Tạo tài liệu và soạn nháp giúp tôi",
      fr: "Un Doc, rédigé pour moi",
      de: "Ein Doc, das Sie für mich entwerfen",
    },
    outcome: {
      en: "A new Doc with an outline first, then a full first draft.",
      "zh-CN": "新建一篇文档，先给大纲，再写完整初稿。",
      "zh-TW": "新建一篇文件，先給大綱，再寫完整初稿。",
      ja: "新しい Doc。まずアウトライン、次に初稿全体。",
      ko: "새 문서. 먼저 개요를, 그다음 전체 초안을 씁니다.",
      es: "Un Doc nuevo: primero un esquema y luego un primer borrador completo.",
      pt: "Um Doc novo: primeiro um roteiro, depois um primeiro rascunho completo.",
      vi: "Tài liệu mới: dàn ý trước, rồi bản nháp đầu hoàn chỉnh.",
      fr: "Un nouveau Doc : d'abord un plan, puis un premier jet complet.",
      de: "Ein neues Doc: zuerst eine Gliederung, dann ein vollständiger erster Entwurf.",
    },
    body: {
      en: (t) =>
        `${t}\n\nCreate a Doc and draft its first version from what I describe next. Give me an outline before you write the full draft.`,
      "zh-CN": (t) =>
        `${t}\n\n请创建一篇文档，并根据我接下来的描述起草第一版。写全文之前先给我一个大纲。`,
      "zh-TW": (t) =>
        `${t}\n\n請建立一篇文件，並根據我接下來的描述起草第一版。寫全文之前先給我一個大綱。`,
      ja: (t) =>
        `${t}\n\nDoc を作成し、この後の説明にもとづいて初稿を書いてください。全文を書く前にアウトラインを見せてください。`,
      ko: (t) =>
        `${t}\n\n문서를 만들고, 제가 이어서 설명하는 내용으로 첫 번째 초안을 써 주세요. 전체 초안을 쓰기 전에 개요를 먼저 보여 주세요.`,
      es: (t) =>
        `${t}\n\nCrea un Doc y redacta su primera versión a partir de lo que te describa a continuación. Dame un índice antes de escribir el borrador completo.`,
      pt: (t) =>
        `${t}\n\nCrie um Doc e redija a primeira versão dele com base no que eu descrever em seguida. Me dê um esboço antes de escrever o rascunho completo.`,
      vi: (t) =>
        `${t}\n\nHãy tạo một tài liệu và soạn bản đầu tiên dựa trên những gì tôi mô tả tiếp theo. Cho tôi xem dàn ý trước khi viết bản nháp đầy đủ.`,
      fr: (t) =>
        `${t}\n\nCréez un Doc et rédigez-en la première version d'après ce que je décrirai ensuite. Donnez-moi un plan avant d'écrire le brouillon complet.`,
      de: (t) =>
        `${t}\n\nErstellen Sie ein Doc und entwerfen Sie die erste Fassung anhand dessen, was ich als Nächstes beschreibe. Geben Sie mir eine Gliederung, bevor Sie den vollständigen Entwurf schreiben.`,
    },
  },
  {
    key: "create-folder-structure",
    label: {
      en: "A whole folder structure",
      "zh-CN": "建一套文件夹结构",
      "zh-TW": "建一套資料夾結構",
      ja: "フォルダ構成をまとめて作る",
      ko: "폴더 구조 통째로 만들기",
      es: "Toda una estructura de carpetas",
      pt: "Toda uma estrutura de pastas",
      vi: "Cả một cấu trúc thư mục",
      fr: "Toute une arborescence de dossiers",
      de: "Eine ganze Ordnerstruktur",
    },
    outcome: {
      en: "A full folder plan to read in one go; it's created only after you approve.",
      "zh-CN": "一份能一眼看完的文件夹方案，你确认后才会创建。",
      "zh-TW": "一份能一眼看完的資料夾方案，你確認後才會建立。",
      ja: "一目で読めるフォルダ構成案。承認後に作成します。",
      ko: "한눈에 보이는 폴더 구조 계획. 승인한 뒤에야 만듭니다.",
      es: "Un plan completo de carpetas para leer de una vez; se crea cuando lo apruebes.",
      pt: "Um plano completo de pastas para ler de uma vez; só é criado após sua aprovação.",
      vi: "Kế hoạch thư mục đầy đủ, đọc một lượt; chỉ tạo sau khi bạn duyệt.",
      fr: "Une arborescence complète à lire d'un coup ; créée seulement après votre accord.",
      de: "Ein vollständiger Ordnerplan auf einen Blick; angelegt erst nach Ihrer Freigabe.",
    },
    body: {
      en: (t) =>
        `${t}\n\nI'll describe how I want this area organized. Propose the whole tree — folders, and what goes in each — as a plan I can read in one go, then create it once I approve.`,
      "zh-CN": (t) =>
        `${t}\n\n我会描述这块内容想怎么组织。请把整棵树——有哪些文件夹、每个里面放什么——作为一份我能一眼看完的方案给我，我确认后再创建。`,
      "zh-TW": (t) =>
        `${t}\n\n我會描述這塊內容想怎麼組織。請把整棵樹——有哪些資料夾、每個裡面放什麼——作為一份我能一眼看完的方案給我，我確認後再建立。`,
      ja: (t) =>
        `${t}\n\nこの領域をどう整理したいかを説明します。フォルダ構成と各フォルダの中身を、一度に読める計画としてまとめて提案し、承認後に作成してください。`,
      ko: (t) =>
        `${t}\n\n이 영역을 어떻게 정리하고 싶은지 설명할게요. 폴더와 각 폴더에 들어갈 내용을 포함한 전체 트리를 한눈에 읽을 수 있는 계획으로 제안하고, 제가 승인하면 만들어 주세요.`,
      es: (t) =>
        `${t}\n\nTe describiré cómo quiero organizar esta zona. Propón el árbol completo (las carpetas y qué va en cada una) como un plan que pueda leer de una vez y créalo cuando yo lo apruebe.`,
      pt: (t) =>
        `${t}\n\nVou descrever como quero organizar esta área. Proponha a árvore inteira — as pastas e o que vai em cada uma — como um plano que eu possa ler de uma vez e crie-a depois que eu aprovar.`,
      vi: (t) =>
        `${t}\n\nTôi sẽ mô tả cách tôi muốn tổ chức khu vực này. Hãy đề xuất toàn bộ cây thư mục — các thư mục và nội dung của từng thư mục — dưới dạng một kế hoạch tôi đọc được một lượt, rồi tạo sau khi tôi duyệt.`,
      fr: (t) =>
        `${t}\n\nJe vais décrire comment je veux organiser cet espace. Proposez l'arborescence complète — les dossiers et ce que contient chacun — sous forme d'un plan que je puisse lire d'un coup, puis créez-la une fois que je l'aurai approuvée.`,
      de: (t) =>
        `${t}\n\nIch beschreibe, wie ich diesen Bereich organisieren möchte. Schlagen Sie den ganzen Baum vor – die Ordner und was in jeden gehört – als Plan, den ich in einem Zug lesen kann, und legen Sie ihn an, sobald ich zugestimmt habe.`,
    },
  },
  {
    key: "create-from-template",
    label: {
      en: "Set one up from a template",
      "zh-CN": "照模板装一套",
      "zh-TW": "照範本裝一套",
      ja: "テンプレートから用意する",
      ko: "템플릿으로 세팅하기",
      es: "Montar uno a partir de una plantilla",
      pt: "Montar um a partir de um modelo",
      vi: "Dựng một bộ từ mẫu có sẵn",
      fr: "En installer un à partir d'un modèle",
      de: "Eines aus einer Vorlage einrichten",
    },
    outcome: {
      en: "A recommended template and what it will create, before anything is installed.",
      "zh-CN": "推荐一个合适的模板，并在安装前说明它会创建什么。",
      "zh-TW": "推薦一個合適的範本，並在安裝前說明它會建立什麼。",
      ja: "おすすめのテンプレートと、インストール前に作成される内容。",
      ko: "추천 템플릿과 설치 전에 무엇이 만들어지는지에 대한 설명.",
      es: "Una plantilla recomendada y lo que creará, antes de instalar nada.",
      pt: "Um modelo recomendado e o que ele vai criar, antes de instalar qualquer coisa.",
      vi: "Một mẫu được đề xuất và những gì nó sẽ tạo, trước khi cài đặt.",
      fr: "Un modèle recommandé et ce qu'il va créer, avant toute installation.",
      de: "Eine empfohlene Vorlage und was sie anlegt, bevor etwas installiert wird.",
    },
    body: {
      en: (t) =>
        `${t}\n\nLook at what's available in the template center, recommend the one that fits what I describe next, and tell me what it will create before installing it.`,
      "zh-CN": (t) =>
        `${t}\n\n请看看模板中心里有什么，根据我接下来的描述推荐最合适的一个，并在安装前告诉我它会创建哪些东西。`,
      "zh-TW": (t) =>
        `${t}\n\n請看看範本中心裡有什麼，根據我接下來的描述推薦最合適的一個，並在安裝前告訴我它會建立哪些東西。`,
      ja: (t) =>
        `${t}\n\nテンプレートセンターにあるものを確認し、この後の説明に合うものを推薦してください。インストールする前に、何が作成されるかを教えてください。`,
      ko: (t) =>
        `${t}\n\n템플릿 센터에 무엇이 있는지 살펴보고, 제가 이어서 설명하는 내용에 맞는 것을 추천해 주세요. 설치하기 전에 무엇이 만들어지는지 알려 주세요.`,
      es: (t) =>
        `${t}\n\nMira qué hay disponible en el centro de plantillas, recomiéndame la que mejor encaje con lo que te describa a continuación y dime qué va a crear antes de instalarla.`,
      pt: (t) =>
        `${t}\n\nVeja o que há disponível na central de modelos, recomende o que melhor se encaixa no que eu descrever em seguida e me diga o que ele vai criar antes de instalá-lo.`,
      vi: (t) =>
        `${t}\n\nHãy xem những gì có sẵn trong trung tâm mẫu, giới thiệu mẫu phù hợp nhất với những gì tôi mô tả tiếp theo, và cho tôi biết nó sẽ tạo ra những gì trước khi cài đặt.`,
      fr: (t) =>
        `${t}\n\nRegardez ce qui est disponible dans le centre de modèles, recommandez celui qui correspond le mieux à ce que je décrirai ensuite, et dites-moi ce qu'il va créer avant de l'installer.`,
      de: (t) =>
        `${t}\n\nSehen Sie sich an, was im Vorlagencenter verfügbar ist, empfehlen Sie die Vorlage, die am besten zu dem passt, was ich als Nächstes beschreibe, und sagen Sie mir, was sie erstellen wird, bevor Sie sie installieren.`,
    },
  },
];

const CREATE_CAPABILITY_TEMPLATE: Record<
  CoreLocale,
  (target: string, typeLabel: string, nodeType: string) => string
> = {
  en: (target, typeLabel, nodeType) =>
    `${target}\n\nCreate a new ${typeLabel} (node type: "${nodeType}") here.\nAsk me for its name and anything else you need before creating it.`,
  "zh-CN": (target, typeLabel, nodeType) =>
    `${target}\n\n请在这里创建一个新的 ${typeLabel}（节点类型：「${nodeType}」）。\n创建前先问我它的名字，以及你还需要的其他信息。`,
  "zh-TW": (target, typeLabel, nodeType) =>
    `${target}\n\n請在這裡建立一個新的 ${typeLabel}（節點類型：「${nodeType}」）。\n建立前先問我它的名字，以及你還需要的其他資訊。`,
  ja: (target, typeLabel, nodeType) =>
    `${target}\n\nここに新しい ${typeLabel}（ノードタイプ：「${nodeType}」）を作成してください。\n作成する前に、名前と必要な情報を私に確認してください。`,
  ko: (target, typeLabel, nodeType) =>
    `${target}\n\n여기에 ${typeLabel}(노드 유형: "${nodeType}") 항목을 새로 만들어 주세요.\n만들기 전에 이름과 그 밖에 필요한 정보를 저에게 물어봐 주세요.`,
  es: (target, typeLabel, nodeType) =>
    `${target}\n\nCrea aquí un nuevo elemento de tipo ${typeLabel} (tipo de nodo: «${nodeType}»).\nAntes de crearlo, pídeme su nombre y cualquier otro dato que necesites.`,
  pt: (target, typeLabel, nodeType) =>
    `${target}\n\nCrie aqui um novo item do tipo ${typeLabel} (tipo de nó: “${nodeType}”).\nAntes de criar, me pergunte o nome dele e qualquer outra informação de que precisar.`,
  vi: (target, typeLabel, nodeType) =>
    `${target}\n\nHãy tạo một ${typeLabel} mới (loại nút: “${nodeType}”) tại đây.\nTrước khi tạo, hãy hỏi tôi tên của nó và mọi thông tin khác bạn cần.`,
  fr: (target, typeLabel, nodeType) =>
    `${target}\n\nCréez ici un nouvel élément de type ${typeLabel} (type de nœud : « ${nodeType} »).\nAvant de le créer, demandez-moi son nom et tout ce dont vous avez encore besoin.`,
  de: (target, typeLabel, nodeType) =>
    `${target}\n\nErstellen Sie hier ein neues Element vom Typ ${typeLabel} (Knotentyp: „${nodeType}“).\nFragen Sie mich vor dem Erstellen nach dem Namen und allem, was Sie sonst noch brauchen.`,
};

/**
 * Prompts for creating something, sibling to `buildNodeAgentPrompts`.
 *
 * A separate entry point rather than a `scope` of the node builder: that one
 * requires `nodeType`/`nodeId`/`nodeName`, none of which exist before the thing
 * is created, and making them optional would weaken the type for every existing
 * caller to serve this one.
 *
 * The capability tier is derived from the same registry filter the form tab's
 * type grid uses, so a newly registered creatable type appears in both at once.
 */
export function buildCreateNodePrompts(
  context: CreateNodePromptContext,
  locale: CoreLocale,
): { scenarios: NodePrompt[]; capabilities: NodePrompt[] } {
  const target = CREATE_TARGET_LINE[locale](context);
  const groupLabels = GROUP_LABELS[locale];

  const scenarios = CREATE_SCENARIOS.map((scenario) =>
    buildCuratedPrompt(scenario, locale, target, "scenario", groupLabels.content),
  );

  const capabilities = listNodeTypes()
    .filter((definition) => definition.capabilities.creatable && !definition.capabilities.hidden)
    .map((definition): NodePrompt => {
      const typeLabel = definition.label;
      const footer = `${MERGE_POLICY[locale]} ${REPLY_LANGUAGE[locale]}`;
      return {
        key: `create-${definition.type}`,
        tier: "capability",
        source: "capability",
        label: CREATE_ITEM_LABEL[locale](typeLabel),
        group: CREATE_GROUP_LABEL[locale],
        body: `${CREATE_CAPABILITY_TEMPLATE[locale](target, typeLabel, definition.type)}\n\n${footer}`,
        target,
        footer,
        intent: "change",
      };
    });

  const guide = createGuide(context, locale);
  const withGuide = (prompt: NodePrompt): NodePrompt => ({ ...prompt, guide });
  return { scenarios: scenarios.map(withGuide), capabilities: capabilities.map(withGuide) };
}
