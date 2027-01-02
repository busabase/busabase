import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { writtenMessage } from "./commit-message";

const contract = resolve(dirname(fileURLToPath(import.meta.url)), "../../../busabase-contract/src");

/** What the API fills in for a `message` nobody wrote, read from the contract itself. */
const contractDefaults = () =>
  readdirSync(contract, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
    .flatMap((file) => {
      const source = readFileSync(join(contract, file), "utf8");
      return [
        ...source.matchAll(
          /\bmessage: z\s*\.string\(\)(?:\s*\.\w+\(\))*\s*\.default\("([^"]+)"\)/g,
        ),
        ...source.matchAll(/DEFAULT_\w*MESSAGE = "([^"]+)"/g),
      ].map(([, words]) => words as string);
    });

describe("writtenMessage", () => {
  it("never passes a default off as somebody's own words", () => {
    const defaults = contractDefaults();
    // Proof that the pattern above still finds them.
    expect(defaults).toEqual(expect.arrayContaining(["Bulk create records", "Update content"]));
    expect(defaults.filter((words) => writtenMessage(words) !== null)).toEqual([]);
  });

  it("keeps what somebody wrote", () => {
    expect(writtenMessage("  Add Acme Corp  ")).toBe("Add Acme Corp");
    expect(writtenMessage(" ")).toBeNull();
  });
});
