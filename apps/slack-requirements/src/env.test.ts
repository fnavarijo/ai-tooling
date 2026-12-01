import { describe, expect, it } from "vitest";
import { loadEnv } from "./env.js";

const valid = {
  SLACK_BOT_TOKEN: "xoxb-123",
  SLACK_APP_TOKEN: "xapp-456",
};

describe("loadEnv", () => {
  it("returns the Slack tokens when they are valid", () => {
    const result = loadEnv(valid);
    expect(result).toEqual({
      ok: true,
      env: { SLACK_BOT_TOKEN: "xoxb-123", SLACK_APP_TOKEN: "xapp-456" },
    });
  });

  it("reports every missing variable by name", () => {
    const result = loadEnv({});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("SLACK_BOT_TOKEN");
    expect(result.error).toContain("SLACK_APP_TOKEN");
  });

  it("rejects tokens with the wrong prefix", () => {
    const result = loadEnv({ SLACK_BOT_TOKEN: "xapp-1", SLACK_APP_TOKEN: "xoxb-2" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("SLACK_BOT_TOKEN");
    expect(result.error).toContain("xoxb-");
    expect(result.error).toContain("SLACK_APP_TOKEN");
    expect(result.error).toContain("xapp-");
  });
});
