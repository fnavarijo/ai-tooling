import { describe, expect, it } from "vitest";
import { parseRepo } from "./repo.js";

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
