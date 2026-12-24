import nodemailer from "nodemailer";
import type Mail from "nodemailer/lib/mailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import type { EmailAccount } from "../types/email";
import { toEmailIntegrationError } from "./email-errors";
import { resolveEmailConnectTarget } from "./email-network-guard";
import type { EmailToolOptions } from "./email-tools";

const CONNECT_TIMEOUT_MS = 20_000;
const SOCKET_TIMEOUT_MS = 60_000;

/** One SMTP connection for `run`, closed afterwards. Auth/network failures become `EmailIntegrationError`. */
export const withSmtpTransport = async <T>(
  account: EmailAccount,
  options: EmailToolOptions,
  run: (transport: Mail<SMTPTransport.SentMessageInfo>) => Promise<T>,
): Promise<T> => {
  const target = await resolveEmailConnectTarget(account.smtp, "smtp", options);
  const transport = nodemailer.createTransport({
    host: target.host,
    port: account.smtp.port,
    // tls: TLS from the first byte. starttls: the upgrade is mandatory, never a plaintext login.
    secure: account.smtp.security === "tls",
    requireTLS: account.smtp.security === "starttls",
    ...(target.servername ? { tls: { servername: target.servername } } : {}),
    auth: { user: account.username ?? account.address, pass: account.password },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    logger: false,
    debug: false,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    return await run(transport);
  } catch (error) {
    throw toEmailIntegrationError(error, "smtp", account.smtp.host, account.password) ?? error;
  } finally {
    transport.close();
  }
};

const addressText = (value: string | Mail.Address) =>
  typeof value === "string" ? value : value.address;

export const sendMail = (account: EmailAccount, options: EmailToolOptions, mail: Mail.Options) =>
  withSmtpTransport(account, options, async (transport) => {
    const info = await transport.sendMail(mail);
    return {
      messageId: info.messageId,
      accepted: (info.accepted ?? []).map(addressText),
      rejected: (info.rejected ?? []).map(addressText),
    };
  });

/** Logs in (EHLO, STARTTLS when required, AUTH) without sending anything. */
export const verifySmtpLogin = (account: EmailAccount, options: EmailToolOptions) =>
  withSmtpTransport(account, options, async (transport) => {
    await transport.verify();
  });
