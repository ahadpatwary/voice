import type { PresignedUrlClient, SyncEngineStats, TextChunk } from "../types";
import * as db from "../db/db";
import { NetworkMonitor } from "./networkMonitor";
import { uploadChunk } from "./s3Uploader";

// ============================================================================
// SyncEngine — the decoupled background process ("arekta process") that
// reads pending chunks from IndexedDB and pushes them to S3.
//
// Design goals (matches what you asked for):
//   - Runs independently of the recorder — recording can keep writing to
//     IndexedDB even if this engine is offline / mid-backoff.
//   - Resumable: on start(), it immediately looks for any `pending`/`failed`
//     chunks left over from a previous tab session and resumes them.
//   - Network-aware: pauses while offline, resumes instantly on 'online'.
//   - Bounded concurrency so we don't fire 200 fetches at once after a long
//     offline period.
//   - A chunk is only marked `synced` after S3 confirms the PUT — so a
//     crash mid-upload just leaves it `pending`/`syncing` and it gets
//     retried next pass. No chunk is ever deleted before it's confirmed.
// ============================================================================

export interface SyncEngineConfig {
  presignedUrlClient: PresignedUrlClient;
  /** How often to sweep IndexedDB for pending work, ms. Default 5s. */
  pollIntervalMs?: number;
  /** Max chunks uploaded concurrently. Default 3. */
  concurrency?: number;
  /** Per-chunk max upload attempts before it's parked as `failed`. Default 5. */
  maxAttemptsPerChunk?: number;
  onStatsChange?: (stats: SyncEngineStats) => void;
}

export class SyncEngine {
  private readonly config: Required<Omit<SyncEngineConfig, "onStatsChange">> &
    Pick<SyncEngineConfig, "onStatsChange">;
  private readonly network = new NetworkMonitor();

  private pollHandle: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private cycleInFlight = false;
  private readonly inFlightChunkIds = new Set<string>();
  private unsubscribeNetwork: (() => void) | null = null;

  constructor(config: SyncEngineConfig) {
    this.config = {
      pollIntervalMs: 5_000,
      concurrency: 3,
      maxAttemptsPerChunk: 5,
      ...config,
    };
  }

  start(): void {
    if (this.running) return;
    this.running = true;

    this.network.start();
    this.unsubscribeNetwork = this.network.on((isOnline) => {
      if (isOnline) void this.runCycle(); // resume immediately on reconnect
    });

    // Flush best-effort on tab close so the last few seconds aren't stranded
    // until the next visit (not a guarantee — browsers may kill the tab —
    // but IndexedDB already has the data durably, so worst case it just
    // waits for the next start()).
    if (typeof window !== "undefined") {
      window.addEventListener("visibilitychange", this.handleVisibilityChange);
    }

    void this.runCycle();
    this.pollHandle = setInterval(() => void this.runCycle(), this.config.pollIntervalMs);
  }

  stop(): void {
    this.running = false;
    if (this.pollHandle) clearInterval(this.pollHandle);
    this.pollHandle = null;
    this.unsubscribeNetwork?.();
    this.network.stop();
    if (typeof window !== "undefined") {
      window.removeEventListener("visibilitychange", this.handleVisibilityChange);
    }
  }

  /** Call this right after writing a fresh chunk so it doesn't wait for the next poll tick. */
  notifyNewChunk(): void {
    void this.runCycle();
  }

  private handleVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") void this.runCycle();
  };

  private async runCycle(): Promise<void> {
    if (!this.running || this.cycleInFlight || !this.network.isOnline) {
      this.reportStats();
      return;
    }
    this.cycleInFlight = true;

    try {
      const pending = await db.getPendingChunks(this.config.concurrency * 4);
      const eligible = pending.filter((c) => !this.inFlightChunkIds.has(c.id));

      const batches = chunkArray(eligible, this.config.concurrency);
      for (const batch of batches) {
        if (!this.running || !this.network.isOnline) break;
        await Promise.all(batch.map((chunk) => this.syncOne(chunk)));
      }
    } finally {
      this.cycleInFlight = false;
      this.reportStats();
    }
  }

  private async syncOne(chunk: TextChunk): Promise<void> {
    this.inFlightChunkIds.add(chunk.id);
    try {
      await db.updateChunk(chunk.id, { status: "syncing" });
      await uploadChunk(chunk, {
        presignedUrlClient: this.config.presignedUrlClient,
        maxAttempts: 1, // the engine itself controls retries across cycles, not per-call
      });
      await db.updateChunk(chunk.id, { status: "synced" });
    } catch (err) {
      const retryCount = chunk.retryCount + 1;
      const gaveUp = retryCount >= this.config.maxAttemptsPerChunk;
      await db.updateChunk(chunk.id, {
        status: "failed",
        retryCount,
        lastError: err instanceof Error ? err.message : String(err),
      });
      if (gaveUp) {
        // Parked — still visible via getSyncStats() / getPendingChunks() for
        // a manual "retry failed uploads" affordance in the UI if you want one.
      }
    } finally {
      this.inFlightChunkIds.delete(chunk.id);
    }
  }

  private async reportStats(): Promise<void> {
    if (!this.config.onStatsChange) return;
    const pending = await db.getPendingChunks(1000);
    this.config.onStatsChange({
      pending: pending.filter((c) => c.status === "pending").length,
      syncing: this.inFlightChunkIds.size,
      synced: 0, // computed per-session via db.getSyncStats(sessionId) in the UI layer
      failed: pending.filter((c) => c.status === "failed").length,
      isOnline: this.network.isOnline,
      isSyncing: this.cycleInFlight,
    });
  }
}

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}
