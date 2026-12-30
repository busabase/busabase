/**
 * One source text, any brand. Every guide, prompt and help page is written once for Busabase;
 * the names below are the only thing that differs between builds.
 *
 * - In a template, use the variable: `npx ${AGENT_BRAND.cliPackage}@latest login`.
 * - For a finished document (setup guide, MCP instructions, help docs), pass it through a renderer.
 *
 * Only names the brand really owns are replaced, each by its own rule. Names that other software
 * reads literally stay as written, because renaming them breaks the instruction:
 * `x-busabase-*` headers, `busabase_*` tools, `busabase.json`, the `busabase` npm and
 * PyPI packages, and the `busabase/busabase` image.
 */
export interface AgentBrandConfig {
  displayName: string;
  cliPackage: string;
  sdkPackage: string;
  skillName: string;
  opsSkillName: string;
  appCreatorSkillName: string;
  skillsRepository: string;
  skillsRepositoryUrl: string;
  templatesRepository: string;
  publicDomain: string;
  mcpResourceScheme: string;
  mcpProviderKey: string;
  envPrefix: string;
  configDirectory: string;
}

export const BUSABASE_AGENT_BRAND: AgentBrandConfig = {
  displayName: "Busabase",
  cliPackage: "busabase-cli",
  sdkPackage: "busabase-sdk",
  skillName: "busabase",
  opsSkillName: "busabase-ops",
  appCreatorSkillName: "busabase-app-creator",
  skillsRepository: "busabase/skills",
  skillsRepositoryUrl: "https://github.com/busabase/skills",
  templatesRepository: "busabase/templates",
  publicDomain: "busabase.com",
  mcpResourceScheme: "busabase",
  mcpProviderKey: "busabase-cloud-mcp",
  envPrefix: "BUSABASE",
  configDirectory: "~/.busabase",
};

/** The brand this build was compiled for: the host injects its profile, anything else is Busabase. */
export const resolveAgentBrand = (injected: string | undefined): AgentBrandConfig =>
  injected ? { ...BUSABASE_AGENT_BRAND, ...JSON.parse(injected) } : BUSABASE_AGENT_BRAND;

export const AGENT_BRAND = resolveAgentBrand(process.env.NEXT_PUBLIC_AGENT_BRAND);

export interface AgentNameOptions {
  /**
   * `false` where the reader is software that only knows `BUSABASE_*` and busabase.com;
   * `"address"` where it can connect anywhere but reads its settings from `BUSABASE_*`.
   */
  connection?: boolean | "address";
  /** Also rename a bare `busabase`, in text where it names the agent skill or plugin. */
  skill?: boolean;
  /** Also rename the product itself, in text that is prose rather than code. */
  product?: boolean;
}

const isBusabase = (brand: AgentBrandConfig) =>
  (Object.keys(BUSABASE_AGENT_BRAND) as (keyof AgentBrandConfig)[]).every(
    (key) => brand[key] === BUSABASE_AGENT_BRAND[key],
  );

/** Replace commands, packages, addresses and variables, and what the options add. */
export function renderAgentNames(
  text: string,
  brand: AgentBrandConfig = AGENT_BRAND,
  { connection = true, skill = false, product = false }: AgentNameOptions = {},
): string {
  if (isBusabase(brand)) return text;
  const skillNames: Record<string, string> = {
    "app-creator": brand.appCreatorSkillName,
    ops: brand.opsSkillName,
  };
  let out = text
    // Only the MCP resources registered by Cloud. Desktop and OAuth links have their own handlers.
    .replace(
      /(?<![\w+.-])busabase:\/\/(?=skill\/|(?:skill|airapp)(?![\w/-]|\.\w))/g,
      () => `${brand.mcpResourceScheme}://`,
    )
    .replace(/(?<![\w-])busabase-cloud-mcp(?![\w-])/g, () => brand.mcpProviderKey)
    .replace(
      /(?<![\w-])busabase-(app-creator|app-package-creator|package-creator|skill-creator|template-creator|template-setup|join-invitation|ops)(?![\w-])/g,
      (_, name: string) => skillNames[name] ?? `${brand.skillName}-${name}`,
    )
    .replace(/(?<![\w-]|apps\/)busabase-cli(?![\w-])/g, () => brand.cliPackage)
    .replace(/(?<![\w-]|apps\/)busabase-sdk(?![\w-])/g, () => brand.sdkPackage)
    .replace(/https:\/\/github\.com\/busabase\/skills(?![\w-])/g, () => brand.skillsRepositoryUrl)
    .replace(/(?<![\w-])busabase\/skills(?![\w-])/g, () => brand.skillsRepository)
    .replace(
      /(~|\$HOME|\$\{HOME\})\/\.busabase(?![\w-])/g,
      (_, home: string) => `${home}${brand.configDirectory.slice(1)}`,
    );
  if (connection) {
    // Not e-mail addresses, and not the file host s1.busabase.com.
    out = out.replace(/(?<![\w@-]|(?<!\w)s1\.)busabase\.com(?![\w-])/g, () => brand.publicDomain);
  }
  if (connection === true) {
    // `env.BUSABASE_*` is code reading what the platform injects, under that exact name.
    out = out.replace(
      /(?<![\w.])BUSABASE_(?=(?:API_KEY|WRITE_API_KEY|BASE_URL|SPACE_ID|PROFILE|CONFIG|PLAYBOOK|TASK)(?!\w)|\*)/g,
      () => `${brand.envPrefix}_`,
    );
  }
  if (skill) {
    out = out
      .replace(
        /(?<![\w-])(plugin:)?busabase([:@])busabase(?![\w-])/g,
        (_, prefix: string | undefined, separator: string) =>
          `${prefix ?? ""}${brand.skillName}${separator}${brand.skillName}`,
      )
      .replace(/(?<![^\s`"'(（「])\/busabase(?![\w/.-])/g, () => `/${brand.skillName}`)
      .replace(/(?<![\w.@:/-])busabase(?![\w/@]|-(?!Skill\b)|:\/\/|\.\w)/g, () => brand.skillName);
  }
  if (product) {
    // Not the SDK class in `new Busabase()` or `import { Busabase }`.
    out = out.replace(
      /(?<![\w-]|import |\{ )(?:(?<!new )Busabase|Busabase(?!\())(?!\w)/g,
      () => brand.displayName,
    );
  }
  return out;
}

/** A complete agent-facing document: the names above plus the display name. */
export function renderAgentBrandText(text: string, brand: AgentBrandConfig = AGENT_BRAND): string {
  return renderAgentNames(text, brand, { skill: true, product: true });
}

export function renderAgentBrandValue<T>(value: T, brand: AgentBrandConfig = AGENT_BRAND): T {
  if (typeof value === "string") return renderAgentBrandText(value, brand) as T;
  if (Array.isArray(value)) {
    return value.map((item) => renderAgentBrandValue(item, brand)) as T;
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, renderAgentBrandValue(item, brand)]),
    ) as T;
  }
  return value;
}
