import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import type { FetchedFile, SkillFetcher, VendoredSkill } from "./sync-skills.js";

const run = promisify(execFile);

/** Fetches a skill with the `git` CLI: a shallow fetch of exactly the pinned commit from GitHub. */
export const gitFetcher: SkillFetcher = {
  async fetch(skill: VendoredSkill): Promise<FetchedFile[]> {
    const work = await mkdtemp(join(tmpdir(), "skills-sync-"));
    try {
      const git = (...args: string[]) => run("git", args, { cwd: work });
      await git("init", "--quiet");
      await git(
        "fetch",
        "--quiet",
        "--depth",
        "1",
        `https://github.com/${skill.repo}.git`,
        skill.commit,
      );
      await git("checkout", "--quiet", "FETCH_HEAD");

      const root = join(work, skill.path);
      const entries = await readdir(root, { recursive: true, withFileTypes: true });
      const files: FetchedFile[] = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const full = join(entry.parentPath, entry.name);
        files.push({ path: relative(root, full), content: await readFile(full) });
      }
      return files;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
};
