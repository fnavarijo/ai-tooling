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

  it("tells the model to look facts up with its tools before asking, and to mention related issues", () => {
    const withTools = wrapForSlack(skill, { tools: ["search_issues", "read_file", "search_code"] });
    expect(withTools).toMatch(/before asking the user/i);
    expect(withTools).toMatch(/duplicate or related issues/i);
    expect(withTools).toMatch(/ya existe #42/);
    expect(withTools).toMatch(/read-only/i);
    expect(withTools).not.toMatch(/no tools/i);
  });

  it("makes the draft tool, not a text summary, the way a conversation ends", () => {
    const withDraft = wrapForSlack(skill, { draftTool: "propose_draft" });
    expect(withDraft).toMatch(/call `propose_draft` instead of/i);
    expect(withDraft).toMatch(/genera el ticket/);
    expect(withDraft).toMatch(/open_questions/);
    expect(withDraft).not.toMatch(/look up facts: propose_draft/);
    expect(prompt).not.toMatch(/propose_draft/);
  });
});
