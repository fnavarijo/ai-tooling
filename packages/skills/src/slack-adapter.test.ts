import { describe, expect, it } from "vitest";
import type { Skill } from "./load-skill.js";
import { wrapForSlack } from "./slack-adapter.js";

const skill: Skill = {
  name: "demo",
  description: "A demo skill.",
  body: "Ask the user about DEMO_RULE.",
  files: [{ path: "FORMAT.md", content: "DEMO_FORMAT_CONTENT" }],
};

describe("wrapForSlack", () => {
  const prompt = wrapForSlack(skill);

  it("embeds the skill and the files it references", () => {
    expect(prompt).toContain("Ask the user about DEMO_RULE.");
    expect(prompt).toContain("FORMAT.md");
    expect(prompt).toContain("DEMO_FORMAT_CONTENT");
  });

  it("asks for Slack mrkdwn and short rounds", () => {
    expect(prompt).toMatch(/mrkdwn/);
    expect(prompt).toMatch(/\*bold\*/);
    expect(prompt).toMatch(/short/i);
  });

  it("answers in the user's language, Spanish by default", () => {
    expect(prompt).toMatch(/language the user writes in/i);
    expect(prompt).toMatch(/Spanish/);
  });

  it("rules out sub-agents, filesystem and shell", () => {
    expect(prompt).toMatch(/sub-agents/i);
    expect(prompt).toMatch(/filesystem/i);
    expect(prompt).toMatch(/shell/i);
  });

  it("lists the tools the bot gives the model, or says there are none", () => {
    expect(prompt).toMatch(/no tools/i);
    expect(wrapForSlack(skill, { tools: ["search_issues", "read_file"] })).toContain(
      "search_issues, read_file",
    );
  });
});
