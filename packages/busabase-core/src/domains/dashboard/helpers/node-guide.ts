/**
 * The one sentence a copied node prompt opens with, and the address that sentence points at.
 *
 *   照这个网址，处理 Busabase 的 Base「客户」：
 *   https://busabase.com/dashboard/<space>/base/<nodeId>.skill
 *
 * Everything the prompt used to spell out after the task (ids, the connection check, the merge
 * rule, the reply language) is served at the address (`workspace-guide.ts`). What stays in the
 * sentence is what a person needs in order to recognise their own prompt: the names, and for a
 * narrowed scope the fence. The fence is stated in both places, because it is the one part whose
 * loss would let "clean up this value" sweep a whole column.
 *
 * Hosts that cannot name an address (no edition, no origin) keep the full-text prompt; see
 * `renderPromptSegments`.
 */

import { getNodeType } from "busabase-contract/domains";
import { AGENT_BRAND } from "../../../agent-brand";
import type { CoreLocale } from "../../../i18n";
import {
  buildNodeSkillUrl,
  LOCAL_SPACE_SEGMENT,
  type NodeSkillTarget,
} from "../../../node-skill-url";
import type { CreateNodePromptContext, NodePromptContext } from "./node-agent-prompts";

export interface AgentGuide {
  /** Localized, ends with the colon that introduces the address. */
  lead: string;
  target: NodeSkillTarget;
  /** The space the prompt was built for; it wins over the host's current one. */
  spaceId?: string;
}

interface LeadCopy {
  /** `node` is the already-quoted "Base “Customers”". */
  node: (node: string) => string;
  record: (node: string, record?: string) => string;
  field: (node: string, field: string) => string;
  cell: (node: string, field: string, record?: string) => string;
  /** A `skill` cell is something to follow, not a value to edit. */
  skillCell: (node: string, field: string, record?: string) => string;
  createIn: (folder: string) => string;
  createAtRoot: (space?: string) => string;
  named: (typeLabel: string, name: string) => string;
}

/** The names below are typed by people, so the brand is filled in here, not replaced afterwards. */
const PRODUCT = AGENT_BRAND.displayName;

const LEADS: Record<CoreLocale, LeadCopy> = {
  en: {
    named: (type, name) => `${type} "${name}"`,
    node: (node) => `Follow this address to work on the ${PRODUCT} ${node}:`,
    record: (node, r) =>
      `Follow this address to work on one record only${r ? `, "${r}",` : ""} in the ${PRODUCT} ${node}. Leave every other record alone:`,
    field: (node, f) =>
      `Follow this address to work on one field only, "${f}", in the ${PRODUCT} ${node}. Leave every other field alone:`,
    cell: (node, f, r) =>
      `Follow this address to work on one value only, the "${f}" field of ${r ? `the record "${r}"` : "one record"} in the ${PRODUCT} ${node}. Leave everything else alone:`,
    skillCell: (node, f, r) =>
      `Follow this address to use the skill in the "${f}" field of ${r ? `the record "${r}"` : "one record"} in the ${PRODUCT} ${node}:`,
    createIn: (folder) =>
      `Follow this address to create something new in the ${PRODUCT} folder "${folder}":`,
    createAtRoot: (space) =>
      `Follow this address to create something new in ${space ? `the ${PRODUCT} space "${space}"` : `my ${PRODUCT} space`}:`,
  },
  "zh-CN": {
    named: (type, name) => `${type}「${name}」`,
    node: (node) => `照这个网址，处理 ${PRODUCT} 的 ${node}：`,
    record: (node, r) =>
      `照这个网址，只处理 ${PRODUCT} 的 ${node}里的一条记录${r ? `「${r}」` : ""}，其他记录不要动：`,
    field: (node, f) =>
      `照这个网址，只处理 ${PRODUCT} 的 ${node}里的「${f}」字段，其他字段不要动：`,
    cell: (node, f, r) =>
      `照这个网址，只处理 ${PRODUCT} 的 ${node}里${r ? `记录「${r}」` : "一条记录"}的「${f}」这一个值，其他都不要动：`,
    skillCell: (node, f, r) =>
      `照这个网址，使用 ${PRODUCT} 的 ${node}里${r ? `记录「${r}」` : "一条记录"}的「${f}」字段存的技能：`,
    createIn: (folder) => `照这个网址，在 ${PRODUCT} 的文件夹「${folder}」里新建内容：`,
    createAtRoot: (space) =>
      `照这个网址，在${space ? ` ${PRODUCT} 空间「${space}」` : `我的 ${PRODUCT} 空间`}里新建内容：`,
  },
  "zh-TW": {
    named: (type, name) => `${type}「${name}」`,
    node: (node) => `照這個網址，處理 ${PRODUCT} 的 ${node}：`,
    record: (node, r) =>
      `照這個網址，只處理 ${PRODUCT} 的 ${node}裡的一筆記錄${r ? `「${r}」` : ""}，其他記錄不要動：`,
    field: (node, f) =>
      `照這個網址，只處理 ${PRODUCT} 的 ${node}裡的「${f}」欄位，其他欄位不要動：`,
    cell: (node, f, r) =>
      `照這個網址，只處理 ${PRODUCT} 的 ${node}裡${r ? `記錄「${r}」` : "一筆記錄"}的「${f}」這一個值，其他都不要動：`,
    skillCell: (node, f, r) =>
      `照這個網址，使用 ${PRODUCT} 的 ${node}裡${r ? `記錄「${r}」` : "一筆記錄"}的「${f}」欄位存的 Skill：`,
    createIn: (folder) => `照這個網址，在 ${PRODUCT} 的資料夾「${folder}」裡新建內容：`,
    createAtRoot: (space) =>
      `照這個網址，在${space ? ` ${PRODUCT} 空間「${space}」` : `我的 ${PRODUCT} 空間`}裡新建內容：`,
  },
  ja: {
    named: (type, name) => `${type}「${name}」`,
    node: (node) => `このアドレスに沿って、${PRODUCT} の ${node}を扱ってください：`,
    record: (node, r) =>
      `このアドレスに沿って、${PRODUCT} の ${node}のレコード${r ? `「${r}」` : ""} 1 件だけを扱ってください。他のレコードには触れないでください：`,
    field: (node, f) =>
      `このアドレスに沿って、${PRODUCT} の ${node}のフィールド「${f}」だけを扱ってください。他のフィールドには触れないでください：`,
    cell: (node, f, r) =>
      `このアドレスに沿って、${PRODUCT} の ${node}の${r ? `レコード「${r}」` : "レコード 1 件"}の「${f}」の値だけを扱ってください。ほかには触れないでください：`,
    skillCell: (node, f, r) =>
      `このアドレスに沿って、${PRODUCT} の ${node}の${r ? `レコード「${r}」` : "レコード 1 件"}の「${f}」フィールドにあるスキルを使ってください：`,
    createIn: (folder) =>
      `このアドレスに沿って、${PRODUCT} のフォルダ「${folder}」に新しく作成してください：`,
    createAtRoot: (space) =>
      `このアドレスに沿って、${space ? `${PRODUCT} のスペース「${space}」` : `私の ${PRODUCT} スペース`}に新しく作成してください：`,
  },
  ko: {
    named: (type, name) => `${type} "${name}"`,
    node: (node) => `이 주소대로 ${PRODUCT} ${node} 작업을 해 주세요:`,
    record: (node, r) =>
      `이 주소대로 ${PRODUCT} ${node}의 레코드 하나${r ? `("${r}")` : ""}만 다뤄 주세요. 다른 레코드는 건드리지 마세요:`,
    field: (node, f) =>
      `이 주소대로 ${PRODUCT} ${node}의 "${f}" 필드만 다뤄 주세요. 다른 필드는 건드리지 마세요:`,
    cell: (node, f, r) =>
      `이 주소대로 ${PRODUCT} ${node}에서 ${r ? `레코드 "${r}"` : "레코드 하나"}의 "${f}" 값 하나만 다뤄 주세요. 나머지는 건드리지 마세요:`,
    skillCell: (node, f, r) =>
      `이 주소대로 ${PRODUCT} ${node}에서 ${r ? `레코드 "${r}"` : "레코드 하나"}의 "${f}" 필드에 있는 스킬을 사용해 주세요:`,
    createIn: (folder) => `이 주소대로 ${PRODUCT} 폴더 "${folder}"에 새로 만들어 주세요:`,
    createAtRoot: (space) =>
      `이 주소대로 ${space ? `${PRODUCT} 스페이스 "${space}"` : `내 ${PRODUCT} 스페이스`}에 새로 만들어 주세요:`,
  },
  es: {
    named: (type, name) => `${type} «${name}»`,
    node: (node) => `Sigue esta dirección para trabajar con ${node} de ${PRODUCT}:`,
    record: (node, r) =>
      `Sigue esta dirección para trabajar con un solo registro${r ? `, «${r}»,` : ""} de ${node} de ${PRODUCT}. No toques ningún otro registro:`,
    field: (node, f) =>
      `Sigue esta dirección para trabajar con un solo campo, «${f}», de ${node} de ${PRODUCT}. No toques ningún otro campo:`,
    cell: (node, f, r) =>
      `Sigue esta dirección para trabajar con un solo valor, el campo «${f}» de ${r ? `el registro «${r}»` : "un registro"} de ${node} de ${PRODUCT}. No toques nada más:`,
    skillCell: (node, f, r) =>
      `Sigue esta dirección para usar la skill del campo «${f}» de ${r ? `el registro «${r}»` : "un registro"} de ${node} de ${PRODUCT}:`,
    createIn: (folder) =>
      `Sigue esta dirección para crear algo nuevo en la carpeta «${folder}» de ${PRODUCT}:`,
    createAtRoot: (space) =>
      `Sigue esta dirección para crear algo nuevo en ${space ? `el espacio «${space}» de ${PRODUCT}` : `mi espacio de ${PRODUCT}`}:`,
  },
  pt: {
    named: (type, name) => `${type} “${name}”`,
    node: (node) => `Siga este endereço para trabalhar em ${node} do ${PRODUCT}:`,
    record: (node, r) =>
      `Siga este endereço para trabalhar em um único registro${r ? `, “${r}”,` : ""} de ${node} do ${PRODUCT}. Não mexa em nenhum outro registro:`,
    field: (node, f) =>
      `Siga este endereço para trabalhar em um único campo, “${f}”, de ${node} do ${PRODUCT}. Não mexa em nenhum outro campo:`,
    cell: (node, f, r) =>
      `Siga este endereço para trabalhar em um único valor, o campo “${f}” de ${r ? `“${r}”` : "um registro"}, em ${node} do ${PRODUCT}. Não mexa em mais nada:`,
    skillCell: (node, f, r) =>
      `Siga este endereço para usar a skill do campo “${f}” de ${r ? `“${r}”` : "um registro"}, em ${node} do ${PRODUCT}:`,
    createIn: (folder) =>
      `Siga este endereço para criar algo novo na pasta “${folder}” do ${PRODUCT}:`,
    createAtRoot: (space) =>
      `Siga este endereço para criar algo novo ${space ? `no espaço “${space}” do ${PRODUCT}` : `no meu espaço do ${PRODUCT}`}:`,
  },
  vi: {
    named: (type, name) => `${type} “${name}”`,
    node: (node) => `Làm theo địa chỉ này để xử lý ${node} trong ${PRODUCT}:`,
    record: (node, r) =>
      `Làm theo địa chỉ này để chỉ xử lý một bản ghi${r ? ` “${r}”` : ""} của ${node} trong ${PRODUCT}. Đừng động vào bản ghi khác:`,
    field: (node, f) =>
      `Làm theo địa chỉ này để chỉ xử lý trường “${f}” của ${node} trong ${PRODUCT}. Đừng động vào trường khác:`,
    cell: (node, f, r) =>
      `Làm theo địa chỉ này để chỉ xử lý một giá trị: trường “${f}” của ${r ? `bản ghi “${r}”` : "một bản ghi"} trong ${node} của ${PRODUCT}. Đừng động vào phần còn lại:`,
    skillCell: (node, f, r) =>
      `Làm theo địa chỉ này để dùng kỹ năng trong trường “${f}” của ${r ? `bản ghi “${r}”` : "một bản ghi"} trong ${node} của ${PRODUCT}:`,
    createIn: (folder) =>
      `Làm theo địa chỉ này để tạo mục mới trong thư mục “${folder}” của ${PRODUCT}:`,
    createAtRoot: (space) =>
      `Làm theo địa chỉ này để tạo mục mới trong ${space ? `không gian ${PRODUCT} “${space}”` : `không gian ${PRODUCT} của tôi`}:`,
  },
  fr: {
    named: (type, name) => `${type} « ${name} »`,
    node: (node) => `Suivez cette adresse pour travailler sur ${node} dans ${PRODUCT} :`,
    record: (node, r) =>
      `Suivez cette adresse pour travailler sur un seul enregistrement${r ? `, « ${r} »,` : ""} de ${node} dans ${PRODUCT}. Ne touchez à aucun autre enregistrement :`,
    field: (node, f) =>
      `Suivez cette adresse pour travailler sur un seul champ, « ${f} », de ${node} dans ${PRODUCT}. Ne touchez à aucun autre champ :`,
    cell: (node, f, r) =>
      `Suivez cette adresse pour travailler sur une seule valeur, le champ « ${f} » de ${r ? `l'enregistrement « ${r} »` : "un enregistrement"} de ${node} dans ${PRODUCT}. Ne touchez à rien d'autre :`,
    skillCell: (node, f, r) =>
      `Suivez cette adresse pour utiliser la compétence du champ « ${f} » de ${r ? `l'enregistrement « ${r} »` : "un enregistrement"} de ${node} dans ${PRODUCT} :`,
    createIn: (folder) =>
      `Suivez cette adresse pour créer un élément dans le dossier ${PRODUCT} « ${folder} » :`,
    createAtRoot: (space) =>
      `Suivez cette adresse pour créer un élément dans ${space ? `l'espace ${PRODUCT} « ${space} »` : `mon espace ${PRODUCT}`} :`,
  },
  de: {
    named: (type, name) => `${type} „${name}“`,
    node: (node) => `Folgen Sie dieser Adresse und arbeiten Sie in ${PRODUCT} an ${node}:`,
    record: (node, r) =>
      `Folgen Sie dieser Adresse und arbeiten Sie in ${PRODUCT} nur an einem Datensatz${r ? ` („${r}“)` : ""} in ${node}. Lassen Sie alle anderen Datensätze unangetastet:`,
    field: (node, f) =>
      `Folgen Sie dieser Adresse und arbeiten Sie in ${PRODUCT} nur am Feld „${f}“ in ${node}. Lassen Sie alle anderen Felder unangetastet:`,
    cell: (node, f, r) =>
      `Folgen Sie dieser Adresse und arbeiten Sie in ${PRODUCT} nur an einem Wert: Feld „${f}“ ${r ? `des Datensatzes „${r}“` : "eines Datensatzes"} in ${node}. Lassen Sie alles andere unangetastet:`,
    skillCell: (node, f, r) =>
      `Folgen Sie dieser Adresse und verwenden Sie in ${PRODUCT} den Skill im Feld „${f}“ ${r ? `des Datensatzes „${r}“` : "eines Datensatzes"} in ${node}:`,
    createIn: (folder) =>
      `Folgen Sie dieser Adresse und erstellen Sie etwas Neues im ${PRODUCT}-Ordner „${folder}“:`,
    createAtRoot: (space) =>
      `Folgen Sie dieser Adresse und erstellen Sie etwas Neues in ${space ? `dem ${PRODUCT}-Space „${space}“` : `meinem ${PRODUCT}-Space`}:`,
  },
};

const scopedGuide = (context: NodePromptContext, locale: CoreLocale): AgentGuide => {
  const copy = LEADS[locale];
  const { nodeId, nodeType, scope = { kind: "node" } } = context;
  const node = copy.named(getNodeType(nodeType)?.label ?? nodeType, context.nodeName);
  switch (scope.kind) {
    case "record":
      return {
        lead: copy.record(node, scope.recordTitle),
        target: { nodeType, nodeId, recordId: scope.recordId },
      };
    case "field":
      return {
        lead: copy.field(node, scope.fieldName),
        target: { nodeType, nodeId, fieldSlug: scope.fieldSlug },
      };
    case "cell": {
      const lead = scope.fieldType === "skill" ? copy.skillCell : copy.cell;
      return {
        lead: lead(node, scope.fieldName, scope.recordTitle),
        target: { nodeType, nodeId, recordId: scope.recordId, fieldSlug: scope.fieldSlug },
      };
    }
    default:
      return { lead: copy.node(node), target: { nodeType, nodeId } };
  }
};

export const nodeGuide = (context: NodePromptContext, locale: CoreLocale): AgentGuide => ({
  ...scopedGuide(context, locale),
  spaceId: context.spaceId,
});

export const createGuide = (context: CreateNodePromptContext, locale: CoreLocale): AgentGuide => {
  const copy = LEADS[locale];
  const spaceId = context.spaceId;
  return context.parentNodeId
    ? {
        lead: copy.createIn(context.parentName ?? context.parentNodeId),
        target: { nodeType: "folder", nodeId: context.parentNodeId, create: true },
        spaceId,
      }
    : { lead: copy.createAtRoot(context.spaceName), target: { create: true }, spaceId };
};

/** Which Busabase the prompt is for, as far as the host knows. */
export interface AgentGuideHost {
  edition?: "cloud" | "desktop";
  /** The prompt host; never an SSR placeholder. */
  origin?: string | null;
  spaceId?: string;
}

/**
 * The opening of a short prompt: the sentence, then the address on its own line. `undefined`
 * when any part of the address is unknown, so a guessed host never reaches an agent.
 */
export const renderAgentGuide = (
  guide: AgentGuide | undefined,
  { edition, origin, spaceId }: AgentGuideHost,
): string | undefined => {
  if (!guide || !edition || !origin) return undefined;
  const space = edition === "cloud" ? (guide.spaceId ?? spaceId) : LOCAL_SPACE_SEGMENT;
  return space ? `${guide.lead}\n${buildNodeSkillUrl(origin, space, guide.target)}` : undefined;
};
