import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";

/**
 * One third-party skill pinned in `skills.json`. Example entry:
 *
 * ```json
 * {
 *   "name": "grilling",
 *   "repo": "mattpocock/skills",
 *   "path": "skills/engineering/grilling",
 *   "commit": "0123456789abcdef0123456789abcdef01234567"
 * }
 * ```
 */
export interface VendoredSkill {
  /** Folder name under `vendor/`, and the name `loadSkill` resolves. */
  name: string;
  /** GitHub repo as `owner/name`. */
  repo: string;
  /** Folder inside the repo that holds the skill's `SKILL.md`. */
  path: string;
  /** Full 40-character commit SHA. Branches and tags are not pins. */
  commit: string;
}

/** Shape of `packages/skills/skills.json`. */
export interface SkillsManifest {
  skills: VendoredSkill[];
}

export interface FetchedFile {
  /** Path relative to the skill's folder. */
  path: string;
  content: string | Uint8Array;
}

/** Reads a skill's folder from its source repo at the pinned commit. */
export interface SkillFetcher {
  fetch(skill: VendoredSkill): Promise<FetchedFile[]>;
}

export interface SyncSkillsOptions {
  manifest: SkillsManifest;
  /** Folder to make match the manifest. Created if missing. */
  vendorDir: string;
  fetcher: SkillFetcher;
}

export interface SyncReport {
  added: string[];
  updated: string[];
  removed: string[];
  unchanged: string[];
}

/** Written into each vendored skill's folder; records which pin the folder holds. */
const SOURCE_FILE = ".source.json";

/**
 * Makes `vendorDir` match the manifest: fetches new or re-pinned skills, deletes
 * folders the manifest no longer lists, and leaves skills already at their pin untouched.
 */
export async function syncSkills(options: SyncSkillsOptions): Promise<SyncReport> {
  const { manifest, vendorDir, fetcher } = options;
  validateManifest(manifest);
  await mkdir(vendorDir, { recursive: true });

  const report: SyncReport = { added: [], updated: [], removed: [], unchanged: [] };
  const wanted = new Set(manifest.skills.map((s) => s.name));

  for (const entry of await readdir(vendorDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || wanted.has(entry.name)) continue;
    await rm(join(vendorDir, entry.name), { recursive: true, force: true });
    report.removed.push(entry.name);
  }

  for (const skill of manifest.skills) {
    const dir = join(vendorDir, skill.name);
    const current = await readSource(dir);
    if (current && samePin(current, skill)) {
      report.unchanged.push(skill.name);
      continue;
    }
    const files = await fetcher.fetch(skill);
    await replaceDir(dir, skill, files);
    (current ? report.updated : report.added).push(skill.name);
  }

  return report;
}

function validateManifest(manifest: SkillsManifest): void {
  const seen = new Set<string>();
  for (const skill of manifest.skills) {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(skill.name) || skill.name.includes("..")) {
      throw new Error(`skills.json: invalid name "${skill.name}" (use a plain folder name)`);
    }
    if (seen.has(skill.name)) throw new Error(`skills.json: duplicate name "${skill.name}"`);
    seen.add(skill.name);
    if (!/^[\w.-]+\/[\w.-]+$/.test(skill.repo)) {
      throw new Error(`skills.json: "${skill.name}" has invalid repo "${skill.repo}" (owner/name)`);
    }
    if (!/^[0-9a-f]{40}$/.test(skill.commit)) {
      throw new Error(
        `skills.json: "${skill.name}" commit must be a full 40-character SHA, got "${skill.commit}"`,
      );
    }
    if (escapes(skill.path)) {
      throw new Error(`skills.json: "${skill.name}" has invalid path "${skill.path}"`);
    }
  }
}

function escapes(path: string): boolean {
  return isAbsolute(path) || normalize(path).split(/[\\/]/).includes("..");
}

async function readSource(dir: string): Promise<VendoredSkill | undefined> {
  try {
    return JSON.parse(await readFile(join(dir, SOURCE_FILE), "utf8")) as VendoredSkill;
  } catch {
    return undefined;
  }
}

function samePin(a: VendoredSkill, b: VendoredSkill): boolean {
  return a.repo === b.repo && a.path === b.path && a.commit === b.commit;
}

/** Writes the skill into a sibling temp folder, then swaps it in, so a failed fetch leaves the old copy. */
async function replaceDir(dir: string, skill: VendoredSkill, files: FetchedFile[]): Promise<void> {
  if (!files.some((f) => f.path === "SKILL.md")) {
    throw new Error(`${skill.repo}@${skill.commit}:${skill.path} has no SKILL.md`);
  }
  const staging = `${dir}.sync-tmp`;
  await rm(staging, { recursive: true, force: true });
  for (const file of files) {
    const target = resolve(staging, file.path);
    const rel = relative(staging, target);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new Error(`${skill.name}: fetched file ${file.path} is outside the skill's folder`);
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content);
  }
  const source = { repo: skill.repo, path: skill.path, commit: skill.commit };
  await writeFile(join(staging, SOURCE_FILE), `${JSON.stringify(source, null, 2)}\n`);
  await rm(dir, { recursive: true, force: true });
  await rename(staging, dir);
}
