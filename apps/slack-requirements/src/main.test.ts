import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const appDir = fileURLToPath(new URL("..", import.meta.url));

describe("main", () => {
  it("logs a fatal error and exits before connecting when config is missing", () => {
    const result = spawnSync(process.execPath, ["--import", "tsx", "src/main.ts"], {
      cwd: appDir,
      env: { PATH: process.env.PATH },
      encoding: "utf8",
      timeout: 15_000,
    });

    expect(result.status).toBe(1);
    // pino writes one JSON line per entry.
    const line = JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "{}");
    expect(line.level).toBe(60);
    expect(line.msg).toContain("Invalid environment configuration");
    expect(line.msg).toContain("SLACK_BOT_TOKEN is missing");
    expect(line.msg).toContain("SLACK_APP_TOKEN is missing");
    expect(line.msg).toContain("ANTHROPIC_API_KEY is missing");
    expect(line.msg).toContain("GITHUB_APP_ID is missing");
    expect(line.msg).toContain("GITHUB_APP_PRIVATE_KEY is missing");
  });
});
