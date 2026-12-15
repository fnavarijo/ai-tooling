import { describe, expect, it } from "vitest";
import { parseRepo, sameRepo } from "./repo.js";

describe("parseRepo", () => {
  it("splits owner/name", () => {
    expect(parseRepo("acme/foody")).toEqual({ owner: "acme", repo: "foody" });
  });

  it.each(["", "acme", "acme/", "/foody", "acme/foody/extra", "acme foody/x"])(
    "rejects %j",
    (value) => {
      expect(() => parseRepo(value)).toThrow(/owner\/name/);
    },
  );
});

describe("sameRepo", () => {
  it("matches owner/name case-insensitively, ignoring surrounding spaces", () => {
    expect(sameRepo("Acme/Foody", " acme/foody ")).toBe(true);
    expect(sameRepo("acme/foody", "acme/docs")).toBe(false);
  });
});
