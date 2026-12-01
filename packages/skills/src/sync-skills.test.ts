import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSkill } from "./load-skill.js";
import {
  type SkillFetcher,
  type SkillsManifest,
  syncSkills,
  type VendoredSkill,
} from "./sync-skills.js";

const shaA = "a".repeat(40);
const shaB = "b".repeat(40);

/** In-memory upstream: files per commit, keyed by `repo@commit:path`. Records every fetch. */
function fakeFetcher(upstream: Record<string, Record<string, string>>) {
  const calls: VendoredSkill[] = [];
  const fetcher: SkillFetcher = {
    async fetch(entry) {
      calls.push(entry);
      const files = upstream[`${entry.repo}@${entry.commit}:${entry.path}`];
      if (!files) throw new Error(`no such upstream: ${entry.repo}@${entry.commit}:${entry.path}`);
      return Object.entries(files).map(([path, content]) => ({ path, content }));
    },
  };
  return { fetcher, calls };
}

const upstream = {
  [`acme/skills@${shaA}:skills/tidy`]: {
    "SKILL.md": "---\nname: tidy\ndescription: Tidy up.\n---\nTidy. See [rules](refs/RULES.md).",
    "refs/RULES.md": "Rule one.",
  },
  [`acme/skills@${shaB}:skills/tidy`]: {
    "SKILL.md": "---\nname: tidy\ndescription: Tidy up v2.\n---\nTidy harder.",
  },
};

function manifest(...skills: VendoredSkill[]): SkillsManifest {
  return { skills };
}

const tidyAtA: VendoredSkill = {
  name: "tidy",
  repo: "acme/skills",
  path: "skills/tidy",
  commit: shaA,
};

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "vendor-"));
}

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(dir.length + 1))
    .sort();
}

describe("syncSkills", () => {
  it("copies a manifest entry into vendor/ so the loader can serve it", async () => {
    const vendorDir = await tempDir();
    const { fetcher } = fakeFetcher(upstream);

    await syncSkills({ manifest: manifest(tidyAtA), vendorDir, fetcher });

    const skill = await loadSkill("tidy", { root: vendorDir });
    expect(skill.description).toBe("Tidy up.");
    expect(skill.files).toEqual([{ path: "refs/RULES.md", content: "Rule one." }]);
  });

  it("replaces a skill whose pinned commit changed, dropping files the new commit lacks", async () => {
    const vendorDir = await tempDir();
    const { fetcher } = fakeFetcher(upstream);
    await syncSkills({ manifest: manifest(tidyAtA), vendorDir, fetcher });

    const report = await syncSkills({
      manifest: manifest({ ...tidyAtA, commit: shaB }),
      vendorDir,
      fetcher,
    });

    expect(report).toEqual({ added: [], updated: ["tidy"], removed: [], unchanged: [] });
    expect(await readFile(join(vendorDir, "tidy/SKILL.md"), "utf8")).toContain("Tidy harder.");
    expect(await listFiles(join(vendorDir, "tidy"))).not.toContain("refs/RULES.md");
  });

  it("removes vendored skills that are no longer in the manifest", async () => {
    const vendorDir = await tempDir();
    const { fetcher } = fakeFetcher(upstream);
    await syncSkills({ manifest: manifest(tidyAtA), vendorDir, fetcher });

    const report = await syncSkills({ manifest: manifest(), vendorDir, fetcher });

    expect(report).toEqual({ added: [], updated: [], removed: ["tidy"], unchanged: [] });
    expect(await readdir(vendorDir)).toEqual([]);
  });

  it("is a no-op when the manifest has not changed", async () => {
    const vendorDir = await tempDir();
    const { fetcher, calls } = fakeFetcher(upstream);
    const first = await syncSkills({ manifest: manifest(tidyAtA), vendorDir, fetcher });
    const before = await readFile(join(vendorDir, "tidy/SKILL.md"), "utf8");

    const second = await syncSkills({ manifest: manifest(tidyAtA), vendorDir, fetcher });

    expect(first).toEqual({ added: ["tidy"], updated: [], removed: [], unchanged: [] });
    expect(second).toEqual({ added: [], updated: [], removed: [], unchanged: ["tidy"] });
    expect(calls).toHaveLength(1);
    expect(await readFile(join(vendorDir, "tidy/SKILL.md"), "utf8")).toBe(before);
  });

  it("creates vendor/ when it does not exist yet", async () => {
    const vendorDir = join(await tempDir(), "vendor");
    const { fetcher } = fakeFetcher(upstream);

    await syncSkills({ manifest: manifest(tidyAtA), vendorDir, fetcher });

    expect(await listFiles(vendorDir)).toContain("tidy/SKILL.md");
  });

  it("removes stray folders without re-fetching pinned skills", async () => {
    const vendorDir = await tempDir();
    const { fetcher, calls } = fakeFetcher(upstream);
    await syncSkills({ manifest: manifest(tidyAtA), vendorDir, fetcher });
    await mkdir(join(vendorDir, "stray"), { recursive: true });
    await writeFile(join(vendorDir, "stray/SKILL.md"), "not in the manifest");

    const report = await syncSkills({ manifest: manifest(tidyAtA), vendorDir, fetcher });

    expect(report.removed).toEqual(["stray"]);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["a branch instead of a commit", { ...tidyAtA, commit: "main" }, /commit/],
    ["a name that escapes vendor/", { ...tidyAtA, name: "../own" }, /name/],
    ["a path that escapes the repo", { ...tidyAtA, path: "../x" }, /path/],
  ])("rejects %s before touching vendor/", async (_label, entry, error) => {
    const vendorDir = await tempDir();
    const { fetcher, calls } = fakeFetcher(upstream);

    await expect(syncSkills({ manifest: manifest(entry), vendorDir, fetcher })).rejects.toThrow(
      error,
    );
    expect(calls).toHaveLength(0);
  });

  it("rejects duplicate names", async () => {
    const vendorDir = await tempDir();
    const { fetcher } = fakeFetcher(upstream);

    await expect(
      syncSkills({ manifest: manifest(tidyAtA, tidyAtA), vendorDir, fetcher }),
    ).rejects.toThrow(/duplicate/i);
  });
});
