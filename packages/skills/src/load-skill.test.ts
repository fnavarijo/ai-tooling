import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSkill } from "./load-skill.js";

async function makeRoot(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "skills-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

const skillMd = `---
name: demo
description: A demo skill.
---

Do the thing. See [the format](FORMAT.md) and [examples](refs/examples.md).
Also [a website](https://example.com) and [the same format again](FORMAT.md).
`;

describe("loadSkill", () => {
  it("loads SKILL.md with its frontmatter and the files it links to", async () => {
    const root = await makeRoot({
      "demo/SKILL.md": skillMd,
      "demo/FORMAT.md": "Format rules.",
      "demo/refs/examples.md": "Example one.",
    });

    const skill = await loadSkill("demo", { root });

    expect(skill.name).toBe("demo");
    expect(skill.description).toBe("A demo skill.");
    expect(skill.body).toContain("Do the thing.");
    expect(skill.body).not.toContain("description:");
    expect(skill.files).toEqual([
      { path: "FORMAT.md", content: "Format rules." },
      { path: "refs/examples.md", content: "Example one." },
    ]);
  });

  it("refuses links that leave the skill's folder", async () => {
    const root = await makeRoot({
      "demo/SKILL.md": "---\nname: demo\ndescription: d\n---\nRead [secrets](../other/SECRET.md).",
      "other/SECRET.md": "nope",
    });

    await expect(loadSkill("demo", { root })).rejects.toThrow(/outside the skill/);
  });

  it("fails clearly when the skill does not exist", async () => {
    const root = await makeRoot({});

    await expect(loadSkill("missing", { root })).rejects.toThrow(/missing/);
  });

  it("searches several roots in order, so own/ and vendor/ skills load the same way", async () => {
    const own = await makeRoot({ "mine/SKILL.md": "---\nname: mine\ndescription: d\n---\nOwn." });
    const vendor = await makeRoot({
      "theirs/SKILL.md": "---\nname: theirs\ndescription: d\n---\nVendored.",
    });
    const roots = [own, vendor];

    expect((await loadSkill("mine", { roots })).body).toBe("Own.");
    expect((await loadSkill("theirs", { roots })).body).toBe("Vendored.");
  });

  it("ignores a root that does not exist", async () => {
    const own = await makeRoot({ "mine/SKILL.md": "---\nname: mine\ndescription: d\n---\nOwn." });

    const skill = await loadSkill("mine", { roots: [own, join(own, "no-vendor-yet")] });

    expect(skill.body).toBe("Own.");
  });

  it("refuses a name found in more than one root", async () => {
    const md = "---\nname: dup\ndescription: d\n---\nBody.";
    const roots = [await makeRoot({ "dup/SKILL.md": md }), await makeRoot({ "dup/SKILL.md": md })];

    await expect(loadSkill("dup", { roots })).rejects.toThrow(/more than one/);
  });

  it("loads our own grilling skill from the repo by default", async () => {
    const skill = await loadSkill("grilling");

    expect(skill.name).toBe("grilling");
    expect(skill.body.length).toBeGreaterThan(200);
  });
});
