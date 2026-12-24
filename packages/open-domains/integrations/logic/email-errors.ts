import type { EmailIntegrationErrorCode } from "../types/email";

/** A failure the host should reflect in the connection's status (see `EmailIntegrationErrorCode`). */
export class EmailIntegrationError extends Error {
  readonly code: EmailIntegrationErrorCode;
  constructor(code: EmailIntegrationErrorCode, message: string) {
    super(message);
    this.name = "EmailIntegrationError";
    this.code = code;
  }
}

/** Something the agent can correct (a missing message or folder, a refused command): returned as an `isError` result. */
export class EmailToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailToolError";
  }
}

export type EmailProtocol = "imap" | "smtp";

const MAX_REASON_CHARS = 160;

const NETWORK_ERROR_CODES = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAI_FAIL",
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EHOSTDOWN",
  "EPIPE",
  // imapflow
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
  "ETIMEOUT",
  "NoConnection",
  "EConnectionClosed",
  "ClosedAfterConnectText",
  "ClosedAfterConnectTLS",
  "STARTTLS_INJECTION",
  "ETHROTTLE",
  // nodemailer
  "ECONNECTION",
  "EDNS",
  "ESOCKET",
  "EPROTOCOL",
]);

/** Server answers to LOGIN / AUTH that mean "wrong address or password" across providers. */
const AUTH_FAILURE_TEXT =
  /AUTHENTICATIONFAILED|LOGIN failed|Login fail|password error|authentication failed|invalid credentials|incorrect password|username and password not accepted/i;

interface ErrorFields {
  code?: string;
  message: string;
  authenticationFailed?: boolean;
  tlsFailed?: boolean;
  serverResponseCode?: string;
  responseStatus?: string;
  responseText?: string;
  response?: string;
}

const readErrorFields = (error: unknown): ErrorFields => {
  if (typeof error !== "object" || error === null) return { message: String(error) };
  const record = error as Record<string, unknown>;
  const text = (key: string) =>
    typeof record[key] === "string" ? (record[key] as string) : undefined;
  return {
    code: text("code"),
    message: text("message") ?? "",
    authenticationFailed: record.authenticationFailed === true,
    tlsFailed: record.tlsFailed === true,
    serverResponseCode: text("serverResponseCode"),
    responseStatus: text("responseStatus"),
    responseText: text("responseText"),
    response: text("response"),
  };
};

/** A one-line, length-capped, password-free excerpt of what the server or socket said. */
export const shortReason = (value: string | undefined, password: string): string => {
  if (!value) return "";
  let text = value
    .replace(/\s+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .trim();
  if (password) text = text.split(password).join("***");
  return text.length > MAX_REASON_CHARS ? `${text.slice(0, MAX_REASON_CHARS)}…` : text;
};

const isCertificateError = (code: string | undefined) =>
  Boolean(
    code &&
      (code.startsWith("ERR_TLS_") ||
        code.startsWith("ERR_SSL_") ||
        code.includes("CERT") ||
        code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE"),
  );

const protocolLabel = (protocol: EmailProtocol) => (protocol === "imap" ? "IMAP" : "SMTP");

/**
 * Maps an imapflow / nodemailer / socket error to `auth_failed` or
 * `connection_failed`, or `null` when it is neither (a refused command, a
 * bug): the caller decides what that becomes. Never includes the password.
 */
export const toEmailIntegrationError = (
  error: unknown,
  protocol: EmailProtocol,
  host: string,
  password: string,
): EmailIntegrationError | null => {
  if (error instanceof EmailIntegrationError) return error;
  const fields = readErrorFields(error);
  const label = protocolLabel(protocol);
  // imapflow's text starts with the command tag and status ("2 NO [AUTHENTICATIONFAILED] …").
  const serverText = (fields.response ?? fields.responseText)?.replace(/^\S+\s+(?:NO|BAD)\s+/i, "");

  const authFailed =
    fields.authenticationFailed ||
    fields.code === "EAUTH" ||
    fields.serverResponseCode === "AUTHENTICATIONFAILED" ||
    (fields.code === undefined && AUTH_FAILURE_TEXT.test(serverText ?? ""));
  if (authFailed) {
    const reason = shortReason(serverText, password);
    return new EmailIntegrationError(
      "auth_failed",
      `The ${label} server ${host} refused the login. Check the address and the app password (授权码), and that ${label} is turned on in the mailbox settings.${reason ? ` Server said: ${reason}` : ""}`,
    );
  }

  if (fields.tlsFailed || fields.code === "ETLS" || isCertificateError(fields.code)) {
    const reason = shortReason(
      fields.code ? `${fields.code}: ${fields.message}` : fields.message,
      password,
    );
    return new EmailIntegrationError(
      "connection_failed",
      `Could not set up a secure (TLS) connection to the ${label} server ${host}${reason ? ` (${reason})` : ""}.`,
    );
  }

  if (fields.code && NETWORK_ERROR_CODES.has(fields.code)) {
    return new EmailIntegrationError(
      "connection_failed",
      `Could not reach the ${label} server ${host} (${fields.code}). Try again later.`,
    );
  }
  return null;
};

/** The reason for a command the server refused (a tagged NO/BAD, a rejected message), or `null`. */
export const refusedCommandReason = (error: unknown, password: string): string | null => {
  const fields = readErrorFields(error);
  if (fields.responseStatus === "NO" || fields.responseStatus === "BAD") {
    return shortReason(fields.responseText ?? fields.response ?? fields.message, password);
  }
  if (fields.code === "EENVELOPE" || fields.code === "EMESSAGE") {
    return shortReason(fields.response ?? fields.message, password);
  }
  return null;
};

/** A short, safe description of an unexpected failure. */
export const unexpectedErrorReason = (error: unknown, password: string): string => {
  const fields = readErrorFields(error);
  return shortReason(fields.code ? `${fields.code}: ${fields.message}` : fields.message, password);
};
