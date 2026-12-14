import { describe, expect, it } from "vitest";
import { CHUNK_SIZE, Manifest, manifestProblems } from "./manifest.js";

const h = (c: string) => c.repeat(64);
const base = {
  format: 1 as const,
  launch: { windows: "Game.exe", args: [] },
  files: [
    { path: "Game.exe", size: CHUNK_SIZE + 10, chunks: [h("a"), h("b")] },
    { path: "data/empty.txt", size: 0, chunks: [] },
  ],
};

describe("Manifest", () => {
  it("accepts a well-formed manifest", () => {
    expect(manifestProblems(Manifest.parse(base))).toEqual([]);
  });

  it("rejects unsafe paths and bad hashes at parse time", () => {
    expect(
      Manifest.safeParse({ ...base, files: [{ path: "../x.dll", size: 0, chunks: [] }] }).success,
    ).toBe(false);
    expect(
      Manifest.safeParse({ ...base, files: [{ path: "a", size: 1, chunks: ["ABC"] }] }).success,
    ).toBe(false);
  });

  it("finds duplicate paths that differ only in case", () => {
    const m = Manifest.parse({
      ...base,
      files: [...base.files, { path: "game.EXE", size: 0, chunks: [] }],
    });
    expect(manifestProblems(m)).toContain("duplicate path: game.EXE");
  });

  it("finds wrong chunk counts, files inside files, and a missing launch file", () => {
    const m = Manifest.parse({
      format: 1,
      launch: { windows: "Missing.exe" },
      files: [
        { path: "a", size: 10, chunks: [] },
        { path: "a/b", size: 0, chunks: [] },
      ],
    });
    expect(manifestProblems(m)).toEqual([
      "a: 10 bytes needs 1 chunks, got 0",
      "a/b is inside a, which is a file",
      "launch file not in build: Missing.exe",
    ]);
  });
});
