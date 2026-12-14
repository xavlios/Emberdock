import type { Manifest } from "@emberdock/shared";
import type { Api, Fetch } from "./api.js";
import { readChunk, scanBuild } from "./scan.js";

export interface PushOptions {
  launch?: string | undefined;
  branch?: string | undefined;
  concurrency?: number;
  log?: (msg: string) => void;
  /** Used for the direct-to-storage uploads (tests swap this out). */
  uploadFetch?: Fetch;
}

const BATCH = 1000; // the API's per-request limit for hashes

export async function push(api: Api, appId: string, dir: string, opts: PushOptions = {}) {
  const log = opts.log ?? (() => {});
  const upload = opts.uploadFetch ?? fetch;

  log(`Scanning ${dir}…`);
  const scan = await scanBuild(dir);
  const launch = opts.launch ?? pickLaunch(scan.files);
  const manifest: Manifest = {
    format: 1,
    launch: { windows: launch, args: [] },
    files: scan.files,
  };
  log(
    `${scan.files.length} files, ${(scan.totalSize / 1024 ** 2).toFixed(1)} MiB, ${scan.chunks.size} unique chunks`,
  );

  const { build_id } = await api.post<{ build_id: string }>(`/v1/apps/${appId}/builds`);
  const hashes = [...scan.chunks.keys()];
  const missing: string[] = [];
  for (let i = 0; i < hashes.length; i += BATCH) {
    const res = await api.post<{ missing: string[] }>(`/v1/builds/${build_id}/chunks/missing`, {
      hashes: hashes.slice(i, i + BATCH),
    });
    missing.push(...res.missing);
  }
  log(
    `Uploading ${missing.length} new chunks (${hashes.length - missing.length} already on Emberdock)…`,
  );

  let done = 0;
  for (let i = 0; i < missing.length; i += BATCH) {
    const batch = missing.slice(i, i + BATCH);
    const { uploads } = await api.post<{
      uploads: Record<string, { url: string; headers: Record<string, string> }>;
    }>(`/v1/builds/${build_id}/chunks/upload-urls`, {
      chunks: batch.map((hash) => ({ hash, size: scan.chunks.get(hash)!.size })),
    });
    await pool(batch, opts.concurrency ?? 8, async (hash) => {
      const u = uploads[hash]!;
      const body = await readChunk(scan.chunks.get(hash)!);
      const res = await upload(u.url, {
        method: "PUT",
        headers: u.headers,
        body: new Uint8Array(body),
      });
      if (!res.ok)
        throw new Error(`upload of chunk ${hash.slice(0, 12)}… failed: HTTP ${res.status}`);
      done++;
    });
    log(`  ${done}/${missing.length}`);
  }

  const result = await api.post<{ status: string; total_size: number }>(
    `/v1/builds/${build_id}/manifest`,
    {
      manifest,
    },
  );
  log(`Build ${build_id}: ${result.status}`);

  if (opts.branch) {
    if (result.status === "ready") {
      await api.put(`/v1/apps/${appId}/branches/${opts.branch}`, { build_id });
      log(`Branch "${opts.branch}" now points to ${build_id}`);
    } else {
      log(
        `Not setting branch "${opts.branch}": the build is ${result.status}. Run \`emberdock branch\` once it's approved.`,
      );
    }
  }
  return { build_id, ...result };
}

function pickLaunch(files: Manifest["files"]) {
  const exes = files.filter((f) => !f.path.includes("/") && f.path.toLowerCase().endsWith(".exe"));
  if (exes.length === 1) return exes[0]!.path;
  throw new Error(
    exes.length === 0
      ? "no .exe at the top of the build folder; pass --launch <path>"
      : `several .exe files (${exes.map((e) => e.path).join(", ")}); pass --launch <path>`,
  );
}

async function pool<T>(items: T[], size: number, work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length) await work(items[next++]!);
    }),
  );
}
