import type { PresignedUrlClient, PresignedUrlRequest, PresignedUrlResponse } from "../types";

// ============================================================================
// EXAMPLE ONLY — this is the single seam where this frontend service talks
// to your own backend. Everything else in this package is self-contained.
// Replace the fetch call with whatever your actual endpoint looks like; the
// SyncEngine only cares that it gets back a PresignedUrlResponse.
//
// Expected backend behavior (for reference, not implemented here):
//   POST /api/voice-chunks/presign
//   body: { sessionId, chunkId, sequenceNumber, contentType }
//   -> generates an S3 PutObject presigned URL scoped to e.g.
//      sessions/{sessionId}/chunks/{chunkId}.json
//   -> returns { uploadUrl, objectKey, expiresAt }
// ============================================================================

export class ApiPresignedUrlClient implements PresignedUrlClient {
  constructor(private readonly baseUrl: string) {}

  async getPresignedUrl(req: PresignedUrlRequest): Promise<PresignedUrlResponse> {
    const res = await fetch(`${this.baseUrl}/api/voice-chunks/presign`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(req),
    });

    if (!res.ok) {
      throw new Error(`Failed to get presigned URL: ${res.status} ${res.statusText}`);
    }

    return (await res.json()) as PresignedUrlResponse;
  }
}
