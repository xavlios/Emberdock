import {
  HeadObjectCommand,
  PutObjectCommand,
  GetObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { Env } from "./env.js";

const URL_TTL_SECONDS = 15 * 60;

/** A signed request the client must make exactly as given (URL plus headers). */
export interface SignedRequest {
  url: string;
  headers: Record<string, string>;
}

export interface Storage {
  /** Upload URL that only accepts these exact bytes: the SHA-256 checksum is part of the signature. */
  uploadUrl(key: string, sha256Hex: string, size: number): Promise<SignedRequest>;
  downloadUrl(key: string): Promise<SignedRequest>;
  exists(key: string): Promise<boolean>;
}

// Chunks are stored per app, so one developer can't plant bad data under a hash another app needs.
export const chunkKey = (appId: string, hash: string) => `apps/${appId}/chunks/${hash}`;

export function createR2Storage(env: Env): Storage {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET) {
    const notConfigured = () =>
      Promise.reject(new Error("R2 storage is not configured (see .env.example)"));
    return { uploadUrl: notConfigured, downloadUrl: notConfigured, exists: notConfigured };
  }
  const s3 = new S3Client({
    region: "auto",
    endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
  });
  return {
    async uploadUrl(key, sha256Hex, size) {
      const checksum = Buffer.from(sha256Hex, "hex").toString("base64");
      const url = await getSignedUrl(
        s3,
        new PutObjectCommand({
          Bucket: R2_BUCKET,
          Key: key,
          ChecksumSHA256: checksum,
          ContentLength: size,
        }),
        { expiresIn: URL_TTL_SECONDS, unhoistableHeaders: new Set(["x-amz-checksum-sha256"]) },
      );
      return { url, headers: { "x-amz-checksum-sha256": checksum } };
    },
    async downloadUrl(key) {
      const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: R2_BUCKET, Key: key }), {
        expiresIn: URL_TTL_SECONDS,
      });
      return { url, headers: {} };
    },
    async exists(key) {
      try {
        await s3.send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: key }));
        return true;
      } catch (err) {
        if ((err as { name?: string }).name === "NotFound") return false;
        throw err;
      }
    },
  };
}
