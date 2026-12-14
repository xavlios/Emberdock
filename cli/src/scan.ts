import { createHash } from "node:crypto";
import { lstat, open, readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { CHUNK_SIZE, isSafeRelativePath, type Manifest } from "@emberdock/shared";

/** Where to find a chunk's bytes on disk, so we can upload it without keeping it in memory. */
export interface ChunkSource {
  file: string;
  offset: number;
  size: number;
}

export interface ScannedBuild {
  files: Manifest["files"];
  chunks: Map<string, ChunkSource>;
  totalSize: number;
}

/** Walk a build folder, split every file into 1 MiB chunks and hash them. */
export async function scanBuild(root: string): Promise<ScannedBuild> {
  const files: Manifest["files"] = [];
  const chunks = new Map<string, ChunkSource>();
  let totalSize = 0;

  async function walk(dir: string) {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : 1)); // byte order: same on every machine
    for (const e of entries) {
      const full = join(dir, e.name);
      const path = relative(root, full).split(sep).join("/");
      // Symlinks could point anywhere on your disk; never follow or upload them.
      if ((await lstat(full)).isSymbolicLink())
        throw new Error(`${path}: symlinks aren't allowed in builds`);
      if (e.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!e.isFile()) throw new Error(`${path}: not a regular file`);
      if (!isSafeRelativePath(path))
        throw new Error(`${path}: name not allowed (see docs/DEVELOPERS.md)`);
      const hashes = await hashFile(full, chunks);
      const size = (await lstat(full)).size;
      totalSize += size;
      files.push({ path, size, chunks: hashes });
    }
  }

  await walk(root);
  if (files.length === 0) throw new Error("the build folder is empty");
  return { files, chunks, totalSize };
}

async function hashFile(file: string, chunks: Map<string, ChunkSource>) {
  const hashes: string[] = [];
  const fh = await open(file, "r");
  try {
    const buf = Buffer.alloc(CHUNK_SIZE);
    for (let offset = 0; ; offset += CHUNK_SIZE) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK_SIZE, offset);
      if (bytesRead === 0) break;
      const hash = createHash("sha256").update(buf.subarray(0, bytesRead)).digest("hex");
      hashes.push(hash);
      if (!chunks.has(hash)) chunks.set(hash, { file, offset, size: bytesRead });
      if (bytesRead < CHUNK_SIZE) break;
    }
  } finally {
    await fh.close();
  }
  return hashes;
}

export async function readChunk(src: ChunkSource): Promise<Buffer> {
  const fh = await open(src.file, "r");
  try {
    const buf = Buffer.alloc(src.size);
    await fh.read(buf, 0, src.size, src.offset);
    return buf;
  } finally {
    await fh.close();
  }
}
