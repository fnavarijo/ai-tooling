import { describe, expect, it } from "vitest";
import { greet } from "./index.js";

describe("greet", () => {
  it("greets by name in Spanish", () => {
    expect(greet("Ana")).toBe("Hola, Ana");
  });
});
