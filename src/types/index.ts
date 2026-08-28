// ============================================================================
// Shared domain types
// ============================================================================

export type ChunkStatus = "pending" | "syncing" | "synced" | "failed";

export interface TextChunk {
  /** Client-generated UUID — used as S3 object key suffix + idempotency key */
  id: string;
  sessionId: string;
  /** Monotonic sequence within the session, for correct re-ordering on the server */
  sequenceNumber: number;
  text: string;
  /** ms since epoch when this chunk of speech started */
  startedAt: number;
  /** ms since epoch when this chunk of speech ended (STT finalized it) */
  endedAt: number;
  status: ChunkStatus;
  /** Number of failed upload attempts so far */
  retryCount: number;
  /** Last error message, kept for debugging / support */
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

export type SessionStatus = "recording" | "paused" | "completed";

export interface RecordingSession {
  id: string;
  status: SessionStatus;
  createdAt: number;
  updatedAt: number;
  /** Set once the user stops the session */
  completedAt?: number;
  /** Total chunk count produced so far, maintained for quick progress UI */
  chunkCount: number;
  /** Total chunk count confirmed synced to S3 */
  syncedChunkCount: number;
}

export interface PresignedUrlRequest {
  sessionId: string;
  chunkId: string;
  sequenceNumber: number;
  contentType: "application/json";
}

export interface PresignedUrlResponse {
  uploadUrl: string;
  /** Final S3 object key, so the client can record what it wrote where */
  objectKey: string;
  /** Any headers the client MUST send on the PUT (e.g. x-amz-server-side-encryption) */
  requiredHeaders?: Record<string, string>;
  expiresAt: number;
}

/**
 * Client contract for fetching a presigned URL. The actual HTTP call to your
 * backend is intentionally NOT implemented here (server-side is out of scope) —
 * inject your real implementation via SyncEngineConfig.presignedUrlClient.
 */
export interface PresignedUrlClient {
  getPresignedUrl(req: PresignedUrlRequest): Promise<PresignedUrlResponse>;
}

export interface VadConfig {
  /** RMS amplitude threshold below which audio is considered silence, 0–1 */
  silenceThreshold: number;
  /** How long (ms) audio must stay below threshold before we treat it as a pause */
  silenceDurationMs: number;
  /** Minimum speech duration (ms) to bother emitting a chunk — filters out clicks/noise blips */
  minSpeechDurationMs: number;
}

export interface SyncEngineStats {
  pending: number;
  syncing: number;
  synced: number;
  failed: number;
  isOnline: boolean;
  isSyncing: boolean;
}
