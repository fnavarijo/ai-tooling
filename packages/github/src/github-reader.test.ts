import { describe, expect, it } from "vitest";
import { toReadError } from "./github-reader.js";

const httpError = (status: number, message: string) =>
  Object.assign(new Error(message), { status });

describe("toReadError", () => {
  it.each([
    [httpError(429, "Too Many Requests"), "rate_limited"],
    [httpError(403, "API rate limit exceeded for installation"), "rate_limited"],
    [httpError(403, "You have exceeded a secondary rate limit"), "rate_limited"],
    [httpError(403, "Resource not accessible by integration"), "other"],
    [httpError(404, "Not Found"), "not_found"],
    [httpError(422, "Validation Failed"), "invalid"],
    [httpError(500, "Server Error"), "other"],
    [new Error("socket hang up"), "other"],
  ])("classifies %s as %s", (error, kind) => {
    expect(toReadError(error)).toMatchObject({ kind, message: error.message });
  });
});
