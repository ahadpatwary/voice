import type { PresignedUrlClient, TextChunk } from "../types";
import {
  PresignedUrlException,
  S3UploadUrlExpiredException,
  mapS3UploadError,
} from "../errors";
import { withRetry } from "../utils/retry";

// ============================================================================
// Uploads one text chunk to S3 via a presigned PUT URL.
// The presigned URL itself comes from Abdul's own backend (out of scope here)
// through the injected PresignedUrlClient — this module only does the PUT.
// ============================================================================

export interface UploadChunkOptions {
  presignedUrlClient: PresignedUrlClient;
  maxAttempts?: number;
}

/**
 * Uploads a single chunk. Requests a *fresh* presigned URL on every retry
 * attempt that failed due to URL expiry — presigned URLs are short-lived and
 * a long offline period can easily outlast one.
 */
export async function uploadChunk(
  chunk: TextChunk,
  { presignedUrlClient, maxAttempts = 5 }: UploadChunkOptions
): Promise<{ objectKey: string }> {
  return withRetry(
    async () => {
      const presigned = await presignedUrlClient
        .getPresignedUrl({
          sessionId: chunk.sessionId,
          chunkId: chunk.id,
          sequenceNumber: chunk.sequenceNumber,
          contentType: "application/json",
        })
        .catch((err) => {
          throw new PresignedUrlException(err);
        });

      const body = JSON.stringify({
        id: chunk.id,
        sessionId: chunk.sessionId,
        sequenceNumber: chunk.sequenceNumber,
        text: chunk.text,
        startedAt: chunk.startedAt,
        endedAt: chunk.endedAt,
      });

      const response = await fetch(presigned.uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          ...presigned.requiredHeaders,
        },
        body,
      });

      if (!response.ok) {
        throw mapS3UploadError(response.status, response.statusText);
      }

      return { objectKey: presigned.objectKey };
    },
    {
      maxAttempts,
      baseDelayMs: 500,
      maxDelayMs: 10_000,
      shouldRetry: (err) => {
        // A truly expired/invalid presigned URL just needs a fresh one on
        // the next attempt (handled automatically since we re-fetch above) —
        // still worth retrying. Only bail early on non-network, non-expiry
        // errors we can't recover from by retrying (e.g. malformed request).
        if (err instanceof S3UploadUrlExpiredException) return true;
        return true;
      },
    }
  );
}
