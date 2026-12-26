import type { RecordVO } from "busabase-contract/types";
import { describe, expect, it } from "vitest";
import {
  buildSkillCellTree,
  findSkillEntryFile,
  getSkillCellFiles,
  isJunkFile,
  isSkillTextFile,
  pickedFolderPath,
} from "./skill-cell";

const ref = (path: string, mimeType = "text/markdown") => ({
  id: `ast_${path}`,
  assetId: `ast_${path}`,
  attachmentId: `att_${path}`,
  url: `/files/${path}`,
  fileName: path.split("/").pop() ?? path,
  mimeType,
  size: 10,
  path,
});

describe("skill cell files", () => {
  it("finds the root SKILL.md in any letter case, never a nested one", () => {
    const find = (...paths: string[]) =>
      findSkillEntryFile(getSkillCellFiles(paths.map((path) => ref(path))))?.path ?? null;
    expect(find("README.html", "SKILL.md")).toBe("SKILL.md");
    expect(find("skill.md")).toBe("skill.md");
    expect(find("references/SKILL.md")).toBeNull();
    expect(find()).toBeNull();
  });

  it("opens text, code and markup as text and leaves media alone", () => {
    const text = (fileName: string, mimeType: string) => isSkillTextFile({ fileName, mimeType });
    expect(text("SKILL.md", "application/octet-stream")).toBe(true);
    expect(text("run.py", "application/octet-stream")).toBe(true);
    expect(text("data.json", "application/json")).toBe(true);
    expect(text("photo.png", "image/png")).toBe(false);
    expect(text("deck.pdf", "application/pdf")).toBe(false);
  });

  it("drops the picked folder's own name and the files an OS leaves behind", () => {
    const at = (webkitRelativePath: string) =>
      pickedFolderPath({ name: webkitRelativePath.split("/").pop() ?? "", webkitRelativePath });
    expect(at("my-skill/SKILL.md")).toBe("SKILL.md");
    expect(at("my-skill/references/a.md")).toBe("references/a.md");
    expect(pickedFolderPath({ name: "SKILL.md" })).toBe("SKILL.md");
    expect([".DS_Store", "references/.DS_Store", ".git/HEAD"].every(isJunkFile)).toBe(true);
    expect(isJunkFile("references/a.md")).toBe(false);
  });

  it("answers the same tree shape a Skill node does", () => {
    const tree = buildSkillCellTree({
      fieldSlug: "playbook",
      files: getSkillCellFiles([ref("references/a.md"), ref("SKILL.md")]),
      name: "delivery",
      record: {
        id: "rec_1",
        headCommitId: "cmt_1",
        base: { nodeId: "nod_1" },
        createdAt: "2026-12-26T00:00:00.000Z",
        updatedAt: "2026-12-26T00:00:00.000Z",
      } as RecordVO,
    });
    expect(tree.node).toMatchObject({ type: "skill", name: "delivery" });
    expect(tree.entryFile).toBe("SKILL.md");
    expect(tree.files.map((file) => file.path)).toEqual(["references/a.md", "SKILL.md"]);
  });
});
