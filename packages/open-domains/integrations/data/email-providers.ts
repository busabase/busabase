import type { EmailProvider } from "../types/email";

/**
 * Mailboxes connected with an app password over IMAP/SMTP. Servers are the
 * providers' published client settings. The password hints say where the
 * setting lives in plain words; keep them short, they sit under the field.
 */
export const EMAIL_PROVIDERS: readonly EmailProvider[] = [
  {
    providerKey: "qq-mail",
    displayName: "QQ 邮箱",
    description: "Search, read, send and organize mail in a QQ Mail mailbox.",
    domains: ["qq.com", "foxmail.com", "vip.qq.com"],
    imap: { host: "imap.qq.com", port: 993, security: "tls" },
    smtp: { host: "smtp.qq.com", port: 465, security: "tls" },
    passwordLabel: "授权码",
    passwordHint:
      "QQ 邮箱网页版「设置 → 账号与安全」里开启 IMAP/SMTP 服务，按提示生成授权码。不是 QQ 密码。",
  },
  {
    providerKey: "netease-163-mail",
    displayName: "网易 163 邮箱",
    description: "Search, read, send and organize mail in a NetEase 163 mailbox.",
    domains: ["163.com"],
    imap: { host: "imap.163.com", port: 993, security: "tls" },
    smtp: { host: "smtp.163.com", port: 465, security: "tls" },
    passwordLabel: "授权码",
    passwordHint:
      "163 邮箱网页版「设置 → POP3/SMTP/IMAP」里开启 IMAP/SMTP 服务，按提示获取授权码。不是登录密码。",
  },
  {
    providerKey: "netease-126-mail",
    displayName: "网易 126 邮箱",
    description: "Search, read, send and organize mail in a NetEase 126 mailbox.",
    domains: ["126.com"],
    imap: { host: "imap.126.com", port: 993, security: "tls" },
    smtp: { host: "smtp.126.com", port: 465, security: "tls" },
    passwordLabel: "授权码",
    passwordHint:
      "126 邮箱网页版「设置 → POP3/SMTP/IMAP」里开启 IMAP/SMTP 服务，按提示获取授权码。不是登录密码。",
  },
  {
    providerKey: "tencent-exmail",
    displayName: "腾讯企业邮",
    description: "Search, read, send and organize mail in a Tencent Exmail (企业邮箱) mailbox.",
    domains: [],
    imap: { host: "imap.exmail.qq.com", port: 993, security: "tls" },
    smtp: { host: "smtp.exmail.qq.com", port: 465, security: "tls" },
    passwordLabel: "密码或客户端专用密码",
    passwordHint:
      "确认「设置 → 客户端设置」里已开启 IMAP/SMTP 服务。开启了微信安全登录的账号，要在「设置 → 账户 → 安全设置」生成客户端专用密码。",
  },
  {
    providerKey: "aliyun-mail",
    displayName: "阿里企业邮箱",
    description: "Search, read, send and organize mail in an Alibaba Mail (阿里企业邮箱) mailbox.",
    domains: [],
    imap: { host: "imap.qiye.aliyun.com", port: 993, security: "tls" },
    smtp: { host: "smtp.qiye.aliyun.com", port: 465, security: "tls" },
    passwordLabel: "密码或三方客户端安全密码",
    passwordHint:
      "确认邮箱设置里已开启 IMAP/SMTP。管理员开启了三方客户端安全密码时，要用生成的安全密码登录。",
  },
  {
    providerKey: "gmail-app-password",
    displayName: "Gmail",
    description: "Search, read, send and organize mail in Gmail with an app password.",
    domains: ["gmail.com", "googlemail.com"],
    imap: { host: "imap.gmail.com", port: 993, security: "tls" },
    smtp: { host: "smtp.gmail.com", port: 465, security: "tls" },
    passwordLabel: "应用专用密码",
    passwordHint:
      "Google 账号开启两步验证后，在「安全性 → 应用专用密码」生成 16 位密码。不是 Google 登录密码。",
  },
  {
    providerKey: "custom-email",
    displayName: "其他邮箱 (IMAP/SMTP)",
    description: "Any mailbox that offers IMAP and SMTP: enter its servers yourself.",
    domains: [],
    passwordLabel: "密码或授权码",
    passwordHint: "填邮箱服务商给第三方客户端用的密码或授权码，服务器地址见服务商的帮助页。",
  },
];

export const CUSTOM_EMAIL_PROVIDER_KEY = "custom-email";

export function findEmailProvider(providerKey: string): EmailProvider | undefined {
  return EMAIL_PROVIDERS.find((provider) => provider.providerKey === providerKey);
}

export function isEmailProviderKey(providerKey: string | null | undefined): boolean {
  return Boolean(providerKey && findEmailProvider(providerKey));
}

/** The catalog provider a typed address most likely belongs to, by its domain. */
export function suggestEmailProvider(address: string): EmailProvider | undefined {
  const domain = address.trim().toLowerCase().split("@")[1];
  if (!domain) return undefined;
  return EMAIL_PROVIDERS.find((provider) => provider.domains.includes(domain));
}
