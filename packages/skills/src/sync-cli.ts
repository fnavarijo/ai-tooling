import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { gitFetcher } from "./git-fetcher.js";
import { vendorSkillsRoot } from "./load-skill.js";
import { type SkillsManifest, syncSkills } from "./sync-skills.js";

/** `pnpm skills:sync`: makes `vendor/` match `skills.json`. */
const manifestPath = fileURLToPath(new URL("../skills.json", import.meta.url));
const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as SkillsManifest;

const report = await syncSkills({ manifest, vendorDir: vendorSkillsRoot, fetcher: gitFetcher });

for (const [label, names] of Object.entries(report)) {
  if (names.length > 0) console.log(`${label}: ${names.join(", ")}`);
}
if (report.added.length + report.updated.length + report.removed.length === 0) {
  console.log("vendor/ already matches skills.json");
}
