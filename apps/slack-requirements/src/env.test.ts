import { describe, expect, it } from "vitest";
import { loadEnv } from "./env.js";

const valid = {
  SLACK_BOT_TOKEN: "xoxb-123",
  SLACK_APP_TOKEN: "xapp-456",
  ANTHROPIC_API_KEY: "sk-ant-789",
  GITHUB_APP_ID: "123456",
  GITHUB_APP_PRIVATE_KEY: "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----\n",
};

describe("loadEnv", () => {
  it("returns the secrets when they are valid", () => {
    const result = loadEnv({ ...valid, UNRELATED: "x" });
    expect(result).toEqual({ ok: true, env: valid });
  });

  it("reports every missing variable by name", () => {
    const result = loadEnv({});
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("SLACK_BOT_TOKEN is missing");
    expect(result.error).toContain("SLACK_APP_TOKEN is missing");
    expect(result.error).toContain("ANTHROPIC_API_KEY is missing");
    expect(result.error).toContain("GITHUB_APP_ID is missing");
    expect(result.error).toContain("GITHUB_APP_PRIVATE_KEY is missing");
  });

  it("rejects a non-numeric GitHub App ID", () => {
    const result = loadEnv({ ...valid, GITHUB_APP_ID: "my-app" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("GITHUB_APP_ID");
  });

  it("rejects a GitHub App private key that is not PEM", () => {
    const result = loadEnv({ ...valid, GITHUB_APP_PRIVATE_KEY: "not-a-key" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("GITHUB_APP_PRIVATE_KEY");
  });

  it("turns literal \\n in the private key into newlines, as .env files often store it", () => {
    const oneLine = "-----BEGIN RSA PRIVATE KEY-----\\nMIIE\\n-----END RSA PRIVATE KEY-----\\n";
    const result = loadEnv({ ...valid, GITHUB_APP_PRIVATE_KEY: oneLine });
    expect(result).toEqual({ ok: true, env: valid });
  });

  it("rejects an empty Anthropic API key", () => {
    const result = loadEnv({ ...valid, ANTHROPIC_API_KEY: "" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("ANTHROPIC_API_KEY");
  });

  it("rejects tokens with the wrong prefix", () => {
    const result = loadEnv({ ...valid, SLACK_BOT_TOKEN: "xapp-1", SLACK_APP_TOKEN: "xoxb-2" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toContain("SLACK_BOT_TOKEN");
    expect(result.error).toContain("xoxb-");
    expect(result.error).toContain("SLACK_APP_TOKEN");
    expect(result.error).toContain("xapp-");
  });
});
