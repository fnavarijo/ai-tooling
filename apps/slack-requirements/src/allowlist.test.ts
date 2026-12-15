import { describe, expect, it } from "vitest";
import { createRepoAllowlist } from "./allowlist.js";
import { FakeGithub } from "./fake-github.js";

function setup() {
  const github = new FakeGithub();
  github.installedRepos = ["acme/foody", "Acme/Docs"];
  let time = 0;
  const allowlist = createRepoAllowlist(() => github.listRepos(), {
    maxAgeMs: 1000,
    now: () => time,
  });
  return {
    github,
    allowlist,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

describe("repo allowlist", () => {
  it("resolves a repo the App can access to GitHub's spelling, whatever the case", async () => {
    const { allowlist } = setup();

    expect(await allowlist.resolve("acme/docs")).toBe("Acme/Docs");
    expect(await allowlist.resolve(" ACME/FOODY ")).toBe("acme/foody");
    expect(await allowlist.list()).toEqual(["Acme/Docs", "acme/foody"]);
  });

  it("rejects a repo the App cannot access, after checking GitHub once more", async () => {
    const { github, allowlist } = setup();
    await allowlist.list();

    expect(await allowlist.resolve("acme/secret")).toBeUndefined();
    expect(github.listRepoCalls).toBe(2);
  });

  it("can look a repo up without asking GitHub again on a miss", async () => {
    const { github, allowlist } = setup();
    await allowlist.list();

    expect(await allowlist.resolve("acme/secret", { reloadOnMiss: false })).toBeUndefined();
    expect(await allowlist.resolve("ACME/docs", { reloadOnMiss: false })).toBe("Acme/Docs");
    expect(github.listRepoCalls).toBe(1);
  });

  it("asks GitHub once while the list is fresh, and again once it is stale", async () => {
    const { github, allowlist, advance } = setup();

    await allowlist.list();
    await allowlist.resolve("acme/foody");
    advance(999);
    await allowlist.list();
    expect(github.listRepoCalls).toBe(1);

    advance(1);
    await allowlist.list();
    expect(github.listRepoCalls).toBe(2);
  });

  it("picks up a repo installed after the list was loaded", async () => {
    const { github, allowlist } = setup();
    await allowlist.list();
    github.installedRepos.push("acme/new");

    expect(await allowlist.resolve("acme/new")).toBe("acme/new");
  });

  it("drops a repo removed from the installation once the list is stale", async () => {
    const { github, allowlist, advance } = setup();
    await allowlist.list();
    github.installedRepos = ["Acme/Docs"];
    advance(1000);

    expect(await allowlist.resolve("acme/foody")).toBeUndefined();
  });

  it("does not cache a failed load", async () => {
    const { github, allowlist } = setup();
    github.failNextList = new Error("HttpError: Bad credentials");

    await expect(allowlist.list()).rejects.toThrow("Bad credentials");
    expect(await allowlist.list()).toEqual(["Acme/Docs", "acme/foody"]);
  });
});
