import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface SkillFile {
  /** Path relative to the skill's folder, as written in the link. */
  path: string;
  content: string;
}

export interface Skill {
  name: string;
  description: string;
  /** SKILL.md without its frontmatter. */
  body: string;
  /** Files SKILL.md links to, in order of first mention. */
  files: SkillFile[];
}

export interface LoadSkillOptions {
  /** Folder holding one sub-folder per skill. Defaults to this package's `own/`. */
  root?: string;
}

/** This package's own skills. Resolves the same from `src/` (tsx, tests) and `dist/` (built). */
const ownSkillsRoot = fileURLToPath(new URL("../own/", import.meta.url));

/**
 * Loads a skill from the repo: `SKILL.md` plus every local file it links to.
 * Never reads from `~/.claude`; links that leave the skill's folder are rejected.
 */
export async function loadSkill(name: string, options: LoadSkillOptions = {}): Promise<Skill> {
  const dir = resolve(options.root ?? ownSkillsRoot, name);
  let raw: string;
  try {
    raw = await readFile(join(dir, "SKILL.md"), "utf8");
  } catch (error) {
    throw new Error(`Skill "${name}" not found at ${dir}`, { cause: error });
  }

  const { meta, body } = splitFrontmatter(raw);
  const files: SkillFile[] = [];
  for (const path of localLinks(body)) {
    const target = resolve(dir, path);
    const rel = relative(dir, target);
    if (rel.startsWith("..") || isAbsolute(rel)) {
      throw new Error(`Skill "${name}" links to ${path}, which is outside the skill's folder`);
    }
    files.push({ path, content: await readFile(target, "utf8") });
  }

  return {
    name: meta.name ?? name,
    description: meta.description ?? "",
    body: body.trim(),
    files,
  };
}

function splitFrontmatter(raw: string): { meta: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!match) return { meta: {}, body: raw };
  const meta: Record<string, string> = {};
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const colon = line.indexOf(":");
    if (colon > 0) meta[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { meta, body: raw.slice(match[0].length) };
}

/** Relative markdown link targets, deduplicated. URLs and in-page anchors are skipped. */
function localLinks(markdown: string): string[] {
  const seen = new Set<string>();
  for (const match of markdown.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = (match[1] ?? "").split("#")[0] ?? "";
    if (target === "" || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
    seen.add(target);
  }
  return [...seen];
}
