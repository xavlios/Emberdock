import { createHash } from "node:crypto";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHUNK_SIZE } from "@emberdock/shared";
import { readChunk, scanBuild } from "../src/scan.js";

const tmp = () => mkdtemp(join(tmpdir(), "edk-scan-"));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

describe("scanBuild", () => {
  it("chunks files at 1 MiB, uses / paths, dedupes identical chunks, and reads them back", async () => {
    const dir = await tmp();
    const big = Buffer.alloc(CHUNK_SIZE * 2 + 5, 1);
    await writeFile(join(dir, "Game.exe"), big);
    await mkdir(join(dir, "data"));
    await writeFile(join(dir, "data", "copy.bin"), big.subarray(0, CHUNK_SIZE));
    await writeFile(join(dir, "data", "empty.txt"), "");

    const scan = await scanBuild(dir);
    expect(scan.files.map((f) => f.path)).toEqual(["Game.exe", "data/copy.bin", "data/empty.txt"]);
    expect(scan.files[0]!.chunks).toHaveLength(3);
    expect(scan.files[2]!.chunks).toEqual([]);
    expect(scan.chunks.size).toBe(2); // the two full chunks are identical, plus the 5-byte tail
    expect(scan.totalSize).toBe(big.length + CHUNK_SIZE);

    const tail = scan.files[0]!.chunks[2]!;
    expect(sha(await readChunk(scan.chunks.get(tail)!))).toBe(tail);
  });

  it("refuses symlinks and names Windows can't handle", async () => {
    const links = await tmp();
    await writeFile(join(links, "Game.exe"), "x");
    await symlink("/etc/passwd", join(links, "passwd"));
    await expect(scanBuild(links)).rejects.toThrow(/symlinks/);

    const names = await tmp();
    await writeFile(join(names, "aux.txt"), "x");
    await expect(scanBuild(names)).rejects.toThrow(/name not allowed/);
  });

  it("refuses an empty folder", async () => {
    await expect(scanBuild(await tmp())).rejects.toThrow(/empty/);
  });
});
