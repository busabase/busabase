import { simpleParser } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer";
import type Mail from "nodemailer/lib/mailer";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmailAccount } from "../types/email";
import { isBlockedIpAddress } from "./email-network-guard";
import {
  callEmailTool,
  EmailIntegrationError,
  resolveEmailAccount,
  verifyEmailAccount,
} from "./email-tools";

interface FakeMessage {
  uid: number;
  flags: Set<string>;
  size: number;
  envelope?: {
    messageId?: string;
    subject?: string;
    date?: Date;
    from?: { name?: string; address?: string }[];
    to?: { name?: string; address?: string }[];
  };
  source?: Buffer;
  headers?: Buffer;
}

interface FakeFolder {
  path: string;
  name: string;
  specialUse?: string;
  messages: FakeMessage[];
}

const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  imapOptions: [] as Record<string, unknown>[],
  imapClient: undefined as unknown,
  transportOptions: [] as Record<string, unknown>[],
  sendMail: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("node:dns", () => ({ lookup: mocks.lookup }));
vi.mock("imapflow", () => ({
  ImapFlow: class {
    constructor(options: Record<string, unknown>) {
      mocks.imapOptions.push(options);
      // biome-ignore lint/correctness/noConstructorReturn: the test double stands in for the real client
      return mocks.imapClient as object;
    }
  },
}));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: (options: Record<string, unknown>) => {
      mocks.transportOptions.push(options);
      return { sendMail: mocks.sendMail, verify: mocks.verify, close: vi.fn() };
    },
  },
}));

/** An in-memory IMAP server. Its SEARCH ignores every criterion, like Tencent Exmail does for FROM/TO. */
const createFakeImap = (folders: FakeFolder[]) => {
  let selected: FakeFolder | undefined;
  let nextUid = 1000;
  const folderOf = (path: string) =>
    folders.find(
      (folder) =>
        folder.path === path || (folder.path === "INBOX" && path.toUpperCase() === "INBOX"),
    );
  const current = () => {
    if (!selected) throw new Error("no mailbox selected");
    return selected;
  };
  const pick = (uids: number[]) =>
    current().messages.filter((message) => uids.includes(message.uid));
  return {
    on: vi.fn(),
    connect: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
    close: vi.fn(),
    list: vi.fn(async () =>
      folders.map((folder) => ({
        path: folder.path,
        name: folder.name,
        flags: new Set<string>(),
        specialUse: folder.specialUse,
        status: {
          messages: folder.messages.length,
          unseen: folder.messages.filter((message) => !message.flags.has("\\Seen")).length,
        },
      })),
    ),
    getMailboxLock: vi.fn(async (path: string, _options?: { readOnly?: boolean }) => {
      const folder = folderOf(path);
      if (!folder)
        throw Object.assign(new Error("Command failed"), {
          responseStatus: "NO",
          mailboxMissing: true,
        });
      selected = folder;
      return { path, release: vi.fn() };
    }),
    search: vi.fn(
      async (_query: Record<string, unknown>, _options?: unknown): Promise<number[] | false> =>
        current().messages.map((message) => message.uid),
    ),
    fetchAll: vi.fn(async (uids: number[], _query?: unknown, _options?: unknown) => pick(uids)),
    fetchOne: vi.fn(
      async (uid: string, _query?: unknown, _options?: unknown) =>
        current().messages.find((message) => message.uid === Number(uid)) ?? false,
    ),
    messageMove: vi.fn(async (uids: number[], destination: string, _options?: unknown) => {
      const target = folderOf(destination);
      if (!target) return false;
      const moving = pick(uids);
      current().messages = current().messages.filter((message) => !uids.includes(message.uid));
      target.messages.push(...moving.map((message) => ({ ...message, uid: nextUid++ })));
      return { path: current().path, destination, uidMap: new Map<number, number>() };
    }),
    messageDelete: vi.fn(async (uids: number[], _options?: unknown) => {
      current().messages = current().messages.filter((message) => !uids.includes(message.uid));
      return true;
    }),
    messageFlagsAdd: vi.fn(async (uids: number[], flags: string[], _options?: unknown) => {
      for (const message of pick(uids)) for (const flag of flags) message.flags.add(flag);
      return true;
    }),
    messageFlagsRemove: vi.fn(async (uids: number[], flags: string[], _options?: unknown) => {
      for (const message of pick(uids)) for (const flag of flags) message.flags.delete(flag);
      return true;
    }),
    append: vi.fn(async (path: string, content: Buffer, flags: string[]) => {
      const folder = folderOf(path);
      if (!folder) return false;
      const uid = nextUid++;
      folder.messages.push({ uid, flags: new Set(flags), size: content.length, source: content });
      return { destination: path, uid };
    }),
  };
};

type FakeImap = ReturnType<typeof createFakeImap>;

const PASSWORD = "s3cret-授权码-0042";
const OPTIONS = { clientName: "Busabase", clientVersion: "9.9.9" };

const qqAccount = (): EmailAccount =>
  resolveEmailAccount("qq-mail", {
    address: " me@qq.com ",
    password: PASSWORD,
    displayName: "Agent Tester",
  });

const customAccount = (overrides: Partial<EmailAccount> = {}): EmailAccount => ({
  ...resolveEmailAccount("custom-email", {
    address: "me@example.org",
    password: PASSWORD,
    imap: { host: "mail.example.org", port: 993, security: "tls" },
    smtp: { host: "mail.example.org", port: 465, security: "tls" },
  }),
  ...overrides,
});

const mime = (mail: Mail.Options) => new MailComposer(mail).compile().build();

const message = (
  uid: number,
  from: { name?: string; address: string },
  subject = `Message ${uid}`,
): FakeMessage => ({
  uid,
  flags: new Set(),
  size: 1000,
  envelope: {
    messageId: `<m${uid}@example.org>`,
    subject,
    date: new Date(Date.UTC(2026, 11, uid % 28 || 1)),
    from: [from],
    to: [{ address: "me@qq.com" }],
  },
});

const useImap = (folders: FakeFolder[]): FakeImap => {
  const client = createFakeImap(folders);
  mocks.imapClient = client;
  return client;
};

const textOf = (result: { content: { text: string }[] }) =>
  result.content.map((item) => item.text).join("\n");

const publicLookup = (addresses: { address: string; family: number }[]) =>
  mocks.lookup.mockImplementation(
    (_host: string, _options: unknown, callback: (error: Error | null, result: unknown) => void) =>
      callback(null, addresses),
  );

beforeEach(() => {
  mocks.lookup.mockReset();
  publicLookup([{ address: "93.184.216.34", family: 4 }]);
  mocks.imapOptions.length = 0;
  mocks.transportOptions.length = 0;
  mocks.imapClient = undefined;
  mocks.sendMail.mockReset();
  mocks.sendMail.mockResolvedValue({
    messageId: "<sent@qq.com>",
    accepted: ["boss@corp.com"],
    rejected: [],
  });
  mocks.verify.mockReset();
  mocks.verify.mockResolvedValue(true);
});

describe("resolveEmailAccount", () => {
  it("fills a catalog provider's servers and ignores servers sent with the form", () => {
    const account = resolveEmailAccount("netease-163-mail", {
      address: "  someone@163.com ",
      password: PASSWORD,
      username: "  ",
      imap: { host: "evil.internal", port: 143, security: "starttls" },
    });
    expect(account).toEqual({
      providerKey: "netease-163-mail",
      address: "someone@163.com",
      password: PASSWORD,
      imap: { host: "imap.163.com", port: 993, security: "tls" },
      smtp: { host: "smtp.163.com", port: 465, security: "tls" },
    });
  });

  it("requires both servers for custom-email and keeps the typed ones", () => {
    const imap = { host: "imap.example.org", port: 143, security: "starttls" as const };
    expect(() =>
      resolveEmailAccount("custom-email", { address: "me@example.org", password: PASSWORD, imap }),
    ).toThrow(/IMAP and the SMTP/);
    const account = resolveEmailAccount("custom-email", {
      address: "me@example.org",
      password: PASSWORD,
      username: "me",
      imap,
      smtp: { host: "smtp.example.org", port: 587, security: "starttls" },
    });
    expect(account.imap).toEqual(imap);
    expect(account.smtp.port).toBe(587);
    expect(account.username).toBe("me");
  });

  it("refuses an unknown provider", () => {
    expect(() => resolveEmailAccount("hotmail-ish", { address: "a@b.com", password: "x" })).toThrow(
      /Unknown/,
    );
  });
});

describe("isBlockedIpAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "100.127.255.255",
    "0.0.0.0",
    "0.1.2.3",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1",
    "fe80::1%eth0",
    "febf::1",
    "fc00::1",
    "fd12:3456:789a::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:a9fe:a9fe", // 169.254.169.254, hex form
    "::127.0.0.1",
    "64:ff9b::a00:1", // NAT64 of 10.0.0.1
    "2002:c0a8:101::1", // 6to4 of 192.168.1.1
    "not-an-ip",
    "",
  ])("refuses %s", (address) => {
    expect(isBlockedIpAddress(address)).toBe(true);
  });

  it.each([
    "8.8.8.8",
    "93.184.216.34",
    "172.32.0.1",
    "172.15.255.255",
    "100.128.0.1",
    "192.169.0.1",
    "11.0.0.1",
    "2606:4700:4700::1111",
    "2408:8000::1",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2002:808:808::1",
  ])("allows %s", (address) => {
    expect(isBlockedIpAddress(address)).toBe(false);
  });
});

describe("network guard", () => {
  it("connects to the checked address while TLS still verifies the host name", async () => {
    useImap([]);
    await verifyEmailAccount(qqAccount(), OPTIONS);
    expect(mocks.lookup).toHaveBeenCalledWith("imap.qq.com", { all: true }, expect.any(Function));
    expect(mocks.imapOptions[0]).toMatchObject({
      host: "93.184.216.34",
      servername: "imap.qq.com",
      port: 993,
      secure: true,
      logger: false,
      auth: { user: "me@qq.com", pass: PASSWORD },
      clientInfo: { name: "Busabase", version: "9.9.9" },
    });
    expect(mocks.transportOptions[0]).toMatchObject({
      host: "93.184.216.34",
      port: 465,
      secure: true,
      tls: { servername: "smtp.qq.com" },
    });
    expect(mocks.verify).toHaveBeenCalledOnce();
  });

  it("prefers an IPv4 answer when the name has both", async () => {
    publicLookup([
      { address: "2606:4700:4700::1111", family: 6 },
      { address: "93.184.216.34", family: 4 },
    ]);
    const client = useImap([{ path: "INBOX", name: "INBOX", messages: [] }]);
    await callEmailTool(qqAccount(), "email_list_folders", {}, OPTIONS);
    expect(mocks.imapOptions[0]?.host).toBe("93.184.216.34");
    expect(client.logout).toHaveBeenCalledOnce();
  });

  it.each([
    [[{ address: "10.0.0.8", family: 4 }]],
    [[{ address: "::ffff:169.254.169.254", family: 6 }]],
    [
      [
        { address: "93.184.216.34", family: 4 },
        { address: "fd00::1", family: 6 },
      ],
    ],
  ])("refuses a host that resolves to a private address (%j)", async (addresses) => {
    publicLookup(addresses);
    useImap([]);
    await expect(verifyEmailAccount(customAccount(), OPTIONS)).rejects.toMatchObject({
      name: "EmailIntegrationError",
      code: "blocked_host",
    });
    expect(mocks.imapOptions).toHaveLength(0);
  });

  it("refuses a private IP literal and a non-standard port without looking anything up", async () => {
    useImap([]);
    await expect(
      verifyEmailAccount(
        customAccount({ imap: { host: "192.168.1.20", port: 993, security: "tls" } }),
        OPTIONS,
      ),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      verifyEmailAccount(
        customAccount({ imap: { host: "mail.example.org", port: 6379, security: "tls" } }),
        OPTIONS,
      ),
    ).rejects.toMatchObject({ code: "blocked_host" });
    await expect(
      verifyEmailAccount(
        customAccount({ smtp: { host: "mail.example.org", port: 25, security: "tls" } }),
        OPTIONS,
      ),
    ).rejects.toMatchObject({ code: "blocked_host" });
    expect(mocks.lookup).toHaveBeenCalledTimes(1); // only the IMAP lookup of the last account
    expect(mocks.transportOptions).toHaveLength(0);
  });

  it("requires STARTTLS on both protocols for starttls servers", async () => {
    useImap([]);
    await verifyEmailAccount(
      customAccount({
        imap: { host: "mail.example.org", port: 143, security: "starttls" },
        smtp: { host: "mail.example.org", port: 587, security: "starttls" },
      }),
      OPTIONS,
    );
    expect(mocks.imapOptions[0]).toMatchObject({ secure: false, doSTARTTLS: true });
    expect(mocks.transportOptions[0]).toMatchObject({ secure: false, requireTLS: true });
  });

  it("allowPrivateNetwork connects by name to any host and port", async () => {
    useImap([]);
    await verifyEmailAccount(
      customAccount({ imap: { host: "localhost", port: 3143, security: "tls" } }),
      { ...OPTIONS, allowPrivateNetwork: true },
    );
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.imapOptions[0]).toMatchObject({ host: "localhost", port: 3143 });
    expect(mocks.imapOptions[0]).not.toHaveProperty("servername");
  });
});

describe("argument validation", () => {
  it.each([
    ["email_nuke", {}, /Unknown tool/],
    ["email_read", {}, /uid/],
    ["email_read", { uid: 0 }, /uid/],
    ["email_search", { since: "2026-02-30" }, /since: Not a real date/],
    ["email_search", { limit: 500 }, /limit/],
    ["email_send", { to: [], text: "hi" }, /at least one recipient/],
    ["email_send", { to: ["Boss <boss@corp.com>"] }, /to\.0/],
    ["email_mark", { uids: [1] }, /read and\/or flagged/],
    ["email_move", { uids: [1], destination: "Archive", force: true }, /force|Unrecognized/],
    [
      "email_send",
      { to: ["a@b.com"], attachments: [{ filename: "x.bin", contentBase64: "not base64!" }] },
      /base64/,
    ],
  ])("%s %j is an isError result", async (tool, args, pattern) => {
    useImap([]);
    const result = await callEmailTool(qqAccount(), tool, args, OPTIONS);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(pattern);
    expect(mocks.imapOptions).toHaveLength(0);
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it("refuses attachments over 10 MB in total", async () => {
    const big = Buffer.alloc(6 * 1024 * 1024).toString("base64");
    const result = await callEmailTool(
      qqAccount(),
      "email_send",
      {
        to: ["a@b.com"],
        attachments: [
          { filename: "a.bin", contentBase64: big },
          { filename: "b.bin", contentBase64: big },
        ],
      },
      OPTIONS,
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/10 MB/);
  });
});

describe("email_search", () => {
  const boss = { name: "王总", address: "boss@corp.com" };
  const inbox = (): FakeFolder => ({
    path: "INBOX",
    name: "INBOX",
    messages: [
      message(1, { address: "news@shop.com" }),
      message(2, boss, "季度报价"),
      message(3, { name: "Alice", address: "alice@corp.com" }),
      message(4, { address: "noreply@bank.com" }),
      message(5, boss, "Re: 季度报价"),
      message(6, { address: "news@shop.com" }),
    ],
  });

  it("re-checks FROM client-side when the server ignores it, newest first", async () => {
    const client = useImap([inbox()]);
    const result = await callEmailTool(qqAccount(), "email_search", { from: "BOSS@corp" }, OPTIONS);
    expect(result.isError).toBeUndefined();
    expect(client.search.mock.calls[0]?.[0]).toMatchObject({ from: "BOSS@corp" });
    expect(client.getMailboxLock).toHaveBeenCalledWith("INBOX", { readOnly: true });
    const structured = result.structuredContent as {
      messages: { uid: number }[];
      truncated: boolean;
    };
    expect(structured.messages.map((item) => item.uid)).toEqual([5, 2]);
    expect(structured.truncated).toBe(false);
    expect(JSON.parse(textOf(result))).toEqual(structured);
  });

  it("matches the sender's display name and subject, and reports truncation at the limit", async () => {
    useImap([inbox()]);
    const byName = await callEmailTool(
      qqAccount(),
      "email_search",
      { from: "王总", limit: 1 },
      OPTIONS,
    );
    expect(byName.structuredContent).toMatchObject({
      messages: [{ uid: 5, from: boss }],
      truncated: true,
    });
    const bySubject = await callEmailTool(
      qqAccount(),
      "email_search",
      { subject: "re: 季度" },
      OPTIONS,
    );
    expect(
      (bySubject.structuredContent as { messages: { uid: number }[] }).messages.map((m) => m.uid),
    ).toEqual([5]);
  });

  it("still finds mail when the server only matches whole addresses (too few hits)", async () => {
    const client = useImap([inbox()]);
    // Like Gmail or GreenMail: a partial FROM matches nothing server-side.
    client.search.mockImplementation(async (query: Record<string, unknown>) =>
      query.from ? [] : [1, 2, 3, 4, 5, 6],
    );
    const result = await callEmailTool(qqAccount(), "email_search", { from: "boss@corp" }, OPTIONS);
    expect(client.search).toHaveBeenCalledTimes(2);
    expect(client.search.mock.calls[1]?.[0]).not.toHaveProperty("from");
    expect(
      (result.structuredContent as { messages: { uid: number }[] }).messages.map((m) => m.uid),
    ).toEqual([5, 2]);
  });

  it("stops after examining a bounded number of server matches", async () => {
    const client = useImap([
      {
        path: "INBOX",
        name: "INBOX",
        messages: Array.from({ length: 700 }, (_, index) =>
          message(index + 1, { address: "news@shop.com" }),
        ),
      },
    ]);
    const result = await callEmailTool(
      qqAccount(),
      "email_search",
      { from: "boss@corp.com" },
      OPTIONS,
    );
    const examined = client.fetchAll.mock.calls.reduce((total, call) => total + call[0].length, 0);
    expect(examined).toBe(500);
    expect(result.structuredContent).toMatchObject({ messages: [], truncated: true });
    expect(result.structuredContent).toHaveProperty("note");
  });

  it("passes non-ASCII text through and turns a refused search into a hint", async () => {
    const client = useImap([inbox()]);
    client.search.mockResolvedValueOnce(false);
    const result = await callEmailTool(
      qqAccount(),
      "email_search",
      { text: "发票", unread: true },
      OPTIONS,
    );
    expect(client.search.mock.calls[0]?.[0]).toEqual({ text: "发票", seen: false });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/cannot search message text/);
  });

  it("reports a missing folder as an isError result", async () => {
    useImap([inbox()]);
    const result = await callEmailTool(
      qqAccount(),
      "email_search",
      { folder: "Archive/2025" },
      OPTIONS,
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/Folder "Archive\/2025" not found/);
  });
});

describe("email_read and email_get_attachment", () => {
  const readFixture = async () => {
    const source = await mime({
      from: { name: "王总", address: "boss@corp.com" },
      to: "me@qq.com",
      subject: "合同",
      messageId: "<contract@corp.com>",
      inReplyTo: "<earlier@corp.com>",
      references: ["<root@corp.com>", "<earlier@corp.com>"],
      html: `<p>请看<b>附件</b> <a href="https://corp.com/sign">签署</a><img src="data:image/png;base64,AAAA"></p><p>${"长".repeat(3000)}</p>`,
      attachments: [
        {
          filename: "notes.csv",
          content: Buffer.from([0xc4, 0xe3, 0xba, 0xc3]),
          contentType: "text/csv; charset=gbk",
        },
        {
          filename: "big.bin",
          content: Buffer.alloc(5 * 1024 * 1024 + 1, 1),
          contentType: "application/octet-stream",
        },
      ],
    });
    return useImap([
      {
        path: "INBOX",
        name: "INBOX",
        messages: [{ uid: 9, flags: new Set(), size: source.length, source }],
      },
    ]);
  };

  it("reads without touching \\Seen, converts HTML and truncates", async () => {
    const client = await readFixture();
    const result = await callEmailTool(
      qqAccount(),
      "email_read",
      { uid: 9, maxChars: 1000 },
      OPTIONS,
    );
    expect(client.getMailboxLock).toHaveBeenCalledWith("INBOX", { readOnly: true });
    expect(client.messageFlagsAdd).not.toHaveBeenCalled();
    const read = result.structuredContent as Record<string, unknown> & { text: string };
    expect(read).toMatchObject({
      uid: 9,
      messageId: "<contract@corp.com>",
      inReplyTo: "<earlier@corp.com>",
      references: ["<root@corp.com>", "<earlier@corp.com>"],
      from: { name: "王总", address: "boss@corp.com" },
      subject: "合同",
      unread: true,
      truncated: true,
      attachments: [
        { index: 0, filename: "notes.csv", contentType: "text/csv", size: 4 },
        {
          index: 1,
          filename: "big.bin",
          contentType: "application/octet-stream",
          size: 5 * 1024 * 1024 + 1,
        },
      ],
    });
    expect(read.text).toHaveLength(1000);
    expect(read.text).toContain("请看附件 签署 [https://corp.com/sign]");
    expect(read.text).not.toContain("data:image");
    expect(read).not.toHaveProperty("contentBase64");
  });

  it("returns an attachment's bytes and decoded text, and refuses one over 5 MB", async () => {
    await readFixture();
    const csv = await callEmailTool(
      qqAccount(),
      "email_get_attachment",
      { uid: 9, index: 0 },
      OPTIONS,
    );
    expect(csv.structuredContent).toMatchObject({
      filename: "notes.csv",
      contentBase64: Buffer.from([0xc4, 0xe3, 0xba, 0xc3]).toString("base64"),
      text: "你好",
    });
    const big = await callEmailTool(
      qqAccount(),
      "email_get_attachment",
      { uid: 9, index: 1 },
      OPTIONS,
    );
    expect(big.isError).toBe(true);
    expect(textOf(big)).toMatch(/at most 5 MB/);
    const missing = await callEmailTool(
      qqAccount(),
      "email_get_attachment",
      { uid: 9, index: 7 },
      OPTIONS,
    );
    expect(textOf(missing)).toMatch(/indexes 0-1/);
  });

  it("reports a missing message as an isError result", async () => {
    await readFixture();
    const result = await callEmailTool(qqAccount(), "email_read", { uid: 404 }, OPTIONS);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/No message with UID 404 in "INBOX"/);
  });
});

describe("email_delete", () => {
  const folders = (): FakeFolder[] => [
    {
      path: "INBOX",
      name: "INBOX",
      messages: [message(1, { address: "a@x.com" }), message(2, { address: "b@x.com" })],
    },
    { path: "Deleted Messages", name: "Deleted Messages", specialUse: "\\Trash", messages: [] },
  ];

  it("moves to the Trash and reports UIDs that were not there", async () => {
    const client = useImap(folders());
    const result = await callEmailTool(qqAccount(), "email_delete", { uids: [1, 99] }, OPTIONS);
    expect(result.structuredContent).toEqual({
      deleted: [1],
      notFound: [99],
      movedTo: "Deleted Messages",
    });
    expect(client.messageMove).toHaveBeenCalledWith([1], "Deleted Messages", { uid: true });
    expect(client.messageDelete).not.toHaveBeenCalled();
  });

  it("erases only the given UIDs when permanent, or when already in the Trash", async () => {
    const client = useImap(folders());
    const permanent = await callEmailTool(
      qqAccount(),
      "email_delete",
      { uids: [2], permanent: true },
      OPTIONS,
    );
    expect(permanent.structuredContent).toEqual({ deleted: [2], notFound: [], movedTo: null });
    expect(client.messageDelete).toHaveBeenCalledWith([2], { uid: true });

    // Trash it first; the fake server gives it UID 1000 there.
    await callEmailTool(qqAccount(), "email_delete", { uids: [1] }, OPTIONS);
    expect(client.messageMove).toHaveBeenCalledTimes(1);
    const inTrash = await callEmailTool(
      qqAccount(),
      "email_delete",
      { folder: "Deleted Messages", uids: [1000] },
      OPTIONS,
    );
    expect(inTrash.structuredContent).toEqual({ deleted: [1000], notFound: [], movedTo: null });
    expect(client.messageDelete).toHaveBeenLastCalledWith([1000], { uid: true });
  });

  it("never erases for good when asked to trash and there is no Trash folder", async () => {
    const client = useImap([folders()[0] as FakeFolder]);
    const result = await callEmailTool(qqAccount(), "email_delete", { uids: [1] }, OPTIONS);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/permanent: true/);
    expect(client.messageDelete).not.toHaveBeenCalled();
    expect(client.messageMove).not.toHaveBeenCalled();
  });

  it("is an isError result when none of the UIDs exist", async () => {
    useImap(folders());
    const result = await callEmailTool(qqAccount(), "email_delete", { uids: [77, 78] }, OPTIONS);
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/77, 78/);
  });
});

describe("email_move and email_mark", () => {
  it("moves into an existing folder and refuses an unknown one", async () => {
    const client = useImap([
      { path: "INBOX", name: "INBOX", messages: [message(1, { address: "a@x.com" })] },
      { path: "其他文件夹/客户", name: "客户", messages: [] },
    ]);
    const unknown = await callEmailTool(
      qqAccount(),
      "email_move",
      { uids: [1], destination: "Clients" },
      OPTIONS,
    );
    expect(unknown.isError).toBe(true);
    expect(client.messageMove).not.toHaveBeenCalled();
    const moved = await callEmailTool(
      qqAccount(),
      "email_move",
      { uids: [1], destination: "其他文件夹/客户" },
      OPTIONS,
    );
    expect(moved.structuredContent).toEqual({
      moved: [1],
      notFound: [],
      destination: "其他文件夹/客户",
    });
  });

  it("adds and removes \\Seen and \\Flagged", async () => {
    const inbox: FakeFolder = {
      path: "INBOX",
      name: "INBOX",
      messages: [message(1, { address: "a@x.com" })],
    };
    inbox.messages[0]?.flags.add("\\Flagged");
    const client = useImap([inbox]);
    const result = await callEmailTool(
      qqAccount(),
      "email_mark",
      { uids: [1], read: true, flagged: false },
      OPTIONS,
    );
    expect(result.structuredContent).toEqual({
      marked: [1],
      notFound: [],
      read: true,
      flagged: false,
    });
    expect(client.messageFlagsAdd).toHaveBeenCalledWith([1], ["\\Seen"], { uid: true });
    expect(client.messageFlagsRemove).toHaveBeenCalledWith([1], ["\\Flagged"], { uid: true });
    expect([...(inbox.messages[0]?.flags ?? [])]).toEqual(["\\Seen"]);
  });
});

describe("email_send and email_save_draft", () => {
  const original = (subject: string): FakeFolder => ({
    path: "INBOX",
    name: "INBOX",
    messages: [
      {
        ...message(7, { address: "boss@corp.com" }, subject),
        envelope: { messageId: "<orig@corp.com>", subject, from: [{ address: "boss@corp.com" }] },
        headers: Buffer.from("References: <root@corp.com>\r\n <mid@corp.com>\r\n\r\n"),
      },
    ],
  });

  it("threads a reply and does not stack Re:", async () => {
    useImap([original("Re: 报价单")]);
    const result = await callEmailTool(
      qqAccount(),
      "email_send",
      { to: ["boss@corp.com"], text: "收到", replyTo: { uid: 7 } },
      OPTIONS,
    );
    expect(result.structuredContent).toEqual({
      messageId: "<sent@qq.com>",
      accepted: ["boss@corp.com"],
      rejected: [],
    });
    expect(mocks.sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { name: "Agent Tester", address: "me@qq.com" },
        to: ["boss@corp.com"],
        subject: "Re: 报价单",
        text: "收到",
        inReplyTo: "<orig@corp.com>",
        references: ["<root@corp.com>", "<mid@corp.com>", "<orig@corp.com>"],
        disableFileAccess: true,
        disableUrlAccess: true,
      }),
    );
  });

  it("adds Re: to a first reply, keeps an explicit subject, and sends attachments as bytes", async () => {
    useImap([original("报价单")]);
    await callEmailTool(
      qqAccount(),
      "email_send",
      { to: ["boss@corp.com"], replyTo: { uid: 7 } },
      OPTIONS,
    );
    expect(mocks.sendMail.mock.calls[0]?.[0]).toMatchObject({ subject: "Re: 报价单" });
    await callEmailTool(
      qqAccount(),
      "email_send",
      {
        to: ["boss@corp.com"],
        subject: "新报价",
        attachments: [{ filename: "q.txt", contentBase64: Buffer.from("hi").toString("base64") }],
      },
      OPTIONS,
    );
    const second = mocks.sendMail.mock.calls[1]?.[0] as Mail.Options;
    expect(second.subject).toBe("新报价");
    expect(second).not.toHaveProperty("inReplyTo");
    expect(second.attachments?.[0]?.content).toEqual(Buffer.from("hi"));
  });

  it("is an isError result when the message replied to does not exist, and sends nothing", async () => {
    useImap([original("x")]);
    const result = await callEmailTool(
      qqAccount(),
      "email_send",
      { to: ["boss@corp.com"], replyTo: { uid: 8 } },
      OPTIONS,
    );
    expect(result.isError).toBe(true);
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it("appends a threaded draft with Bcc and a derived text part to the Drafts folder", async () => {
    const client = useImap([
      original("报价单"),
      { path: "草稿箱", name: "草稿箱", specialUse: "\\Drafts", messages: [] },
    ]);
    const result = await callEmailTool(
      qqAccount(),
      "email_save_draft",
      { bcc: ["hidden@corp.com"], html: "<p>Hello <b>there</b></p>", replyTo: { uid: 7 } },
      OPTIONS,
    );
    expect(result.structuredContent).toEqual({ folder: "草稿箱", uid: 1000 });
    expect(mocks.sendMail).not.toHaveBeenCalled();
    const [path, source, flags] = client.append.mock.calls[0] ?? [];
    expect(path).toBe("草稿箱");
    expect(flags).toEqual(["\\Draft", "\\Seen"]);
    const draft = await simpleParser(source as Buffer);
    expect(draft.subject).toBe("Re: 报价单");
    expect(draft.inReplyTo).toBe("<orig@corp.com>");
    expect(draft.references).toEqual(["<root@corp.com>", "<mid@corp.com>", "<orig@corp.com>"]);
    expect((Array.isArray(draft.bcc) ? draft.bcc[0] : draft.bcc)?.value[0]?.address).toBe(
      "hidden@corp.com",
    );
    expect(draft.text?.trim()).toBe("Hello there");
  });
});

describe("login and network failures", () => {
  it("maps an IMAP login refusal to auth_failed without the password", async () => {
    const client = useImap([]);
    client.connect.mockRejectedValueOnce(
      Object.assign(new Error("Command failed"), {
        authenticationFailed: true,
        responseStatus: "NO",
        response: `[AUTHENTICATIONFAILED] Login fail. password ${PASSWORD} is incorrect`,
      }),
    );
    const failure = await callEmailTool(qqAccount(), "email_list_folders", {}, OPTIONS).catch(
      (error) => error,
    );
    expect(failure).toBeInstanceOf(EmailIntegrationError);
    expect(failure.code).toBe("auth_failed");
    expect(failure.message).toMatch(/IMAP server imap\.qq\.com refused the login/);
    expect(failure.message).not.toContain(PASSWORD);
    expect(client.logout).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalled();
  });

  it("maps an SMTP EAUTH to auth_failed and a refused connection to connection_failed", async () => {
    useImap([]);
    mocks.verify.mockRejectedValueOnce(
      Object.assign(new Error(`Invalid login: 535 Error: authentication failed for ${PASSWORD}`), {
        code: "EAUTH",
        response: `535 Error: authentication failed for ${PASSWORD}`,
      }),
    );
    const smtp = await verifyEmailAccount(qqAccount(), OPTIONS).catch((error) => error);
    expect(smtp).toMatchObject({ code: "auth_failed" });
    expect(smtp.message).toMatch(/SMTP server smtp\.qq\.com/);
    expect(smtp.message).not.toContain(PASSWORD);

    const client = useImap([]);
    client.connect.mockRejectedValueOnce(
      Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
    );
    await expect(
      callEmailTool(qqAccount(), "email_list_folders", {}, OPTIONS),
    ).rejects.toMatchObject({
      code: "connection_failed",
    });
  });

  it.each([
    [
      { tlsFailed: true, message: "Server does not support STARTTLS" },
      /Server does not support STARTTLS/,
    ],
    [
      { code: "ERR_TLS_CERT_ALTNAME_INVALID", message: "Hostname/IP does not match" },
      /ERR_TLS_CERT_ALTNAME_INVALID/,
    ],
  ])("maps a TLS failure to connection_failed (%j)", async (fields, pattern) => {
    const client = useImap([]);
    client.connect.mockRejectedValueOnce(Object.assign(new Error(fields.message), fields));
    const failure = await callEmailTool(qqAccount(), "email_list_folders", {}, OPTIONS).catch(
      (error) => error,
    );
    expect(failure).toMatchObject({ code: "connection_failed" });
    expect(failure.message).toMatch(/secure \(TLS\) connection to the IMAP server imap\.qq\.com/);
    expect(failure.message).toMatch(pattern);
  });

  it("returns a refused command as an isError result, not a connection failure", async () => {
    const client = useImap([
      { path: "INBOX", name: "INBOX", messages: [message(1, { address: "a@x.com" })] },
    ]);
    client.messageFlagsAdd.mockRejectedValueOnce(
      Object.assign(new Error("Command failed"), {
        responseStatus: "NO",
        responseText: "STORE not permitted",
      }),
    );
    const result = await callEmailTool(
      qqAccount(),
      "email_mark",
      { uids: [1], read: true },
      OPTIONS,
    );
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/refused the request: STORE not permitted/);
    expect(client.logout).toHaveBeenCalledOnce();
  });
});
