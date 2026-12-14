import { z } from "zod";
import { isSafeRelativePath } from "./paths.js";

/** Every chunk is exactly this size except the last one of each file. */
export const CHUNK_SIZE = 1024 * 1024;

export const ChunkHash = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "must be a lowercase SHA-256 hex digest");

export const ManifestFile = z.object({
  path: z.string().refine(isSafeRelativePath, "unsafe path"),
  size: z.number().int().min(0),
  chunks: z.array(ChunkHash),
});

export const Manifest = z.object({
  format: z.literal(1),
  launch: z.object({
    windows: z.string(),
    args: z.array(z.string().max(1024)).max(64).default([]),
  }),
  files: z.array(ManifestFile).min(1).max(100_000),
});

export type Manifest = z.infer<typeof Manifest>;

/** What the API signs and the client verifies: the exact JSON string, so key order can't change it. */
export interface SignedManifest {
  app_id: string;
  build_id: string;
  manifest: Manifest;
}

/**
 * Checks that don't need the server: unique paths (ignoring case, as on Windows), no file inside
 * another file's "folder", chunk counts that fit the file size, and a launch file that exists.
 */
export function manifestProblems(m: Manifest): string[] {
  const problems: string[] = [];
  const lower = new Set<string>();
  for (const f of m.files) {
    const key = f.path.toLowerCase();
    if (lower.has(key)) problems.push(`duplicate path: ${f.path}`);
    lower.add(key);
    const expectedChunks = Math.ceil(f.size / CHUNK_SIZE);
    if (f.chunks.length !== expectedChunks) {
      problems.push(
        `${f.path}: ${f.size} bytes needs ${expectedChunks} chunks, got ${f.chunks.length}`,
      );
    }
  }
  for (const f of m.files) {
    const parts = f.path.toLowerCase().split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (lower.has(dir)) problems.push(`${f.path} is inside ${dir}, which is a file`);
    }
  }
  if (!lower.has(m.launch.windows.toLowerCase()))
    problems.push(`launch file not in build: ${m.launch.windows}`);
  return problems;
}
