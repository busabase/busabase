import type { Command } from "commander";
import { describe, expect, it } from "vitest";
import { buildProgram } from "./run";
import { requiredLevelFor } from "./schema-command";

const command = (group: string, name: string): Command => {
  const found = buildProgram()
    .commands.find((c) => c.name() === group)
    ?.commands.find((c) => c.name() === name);
  if (!found) throw new Error(`no command: ${group} ${name}`);
  return found;
};
const flags = (cmd: Command) => cmd.options.map((option) => option.long);

describe("creating a space and setting it up", () => {
  it("offers plain flags, none of them raw JSON", () => {
    expect(flags(command("spaces", "create"))).toContain("--name");
    expect(flags(command("space-settings", "update"))).toEqual(
      expect.arrayContaining([
        "--name",
        "--slug",
        "--description",
        "--skill-name",
        "--skill-display-name",
      ]),
    );
    expect(flags(command("space-settings", "set-join-link"))).toEqual(
      expect.arrayContaining([
        "--enabled",
        "--no-enabled",
        "--requires-approval",
        "--no-requires-approval",
      ]),
    );
  });

  it("points each way of letting people in at the other", () => {
    const help = (group: string, name: string) => {
      const chunks: string[] = [];
      command(group, name)
        .configureOutput({ writeOut: (chunk) => void chunks.push(chunk) })
        .outputHelp();
      return chunks.join("");
    };
    expect(help("members", "create-invite-link")).toContain("space-settings set-join-link");
    expect(help("space-settings", "set-join-link")).toContain("members create-invite-link");
    expect(help("spaces", "create")).toContain("space-settings set-join-link");
  });

  it("says which key level each needs", () => {
    for (const id of ["spaceSettings.get", "spaceBilling.get"]) {
      expect(requiredLevelFor(id)).toEqual({ level: "read", declared: true });
    }
    for (const id of ["spaces.create", "spaceSettings.update", "spaceSettings.setJoinLink"]) {
      expect(requiredLevelFor(id)).toEqual({ level: "manage", declared: true });
    }
  });
});
