import { describe, expect, it } from "vitest";
import { virtualWindow } from "../src/client/virtual.js";

describe("virtual table geometry", () => {
  it("starts at the top with an overscan slice", () => {
    expect(virtualWindow(2000, 0, 34, 360)).toEqual({
      start: 0,
      end: 19,
      top: 0,
      bottom: (2000 - 19) * 34,
    });
  });

  it("clamps negative or oversized scroll positions", () => {
    expect(virtualWindow(10, -5, 34, 340).start).toBe(0);
    const last = virtualWindow(10, 9999, 34, 340);
    expect(last.end).toBe(10);
    expect(last.bottom).toBe(0);
  });

  it("keeps an empty list at zero", () => {
    expect(virtualWindow(0, 0, 34, 340)).toEqual({ start: 0, end: 0, top: 0, bottom: 0 });
  });
});
