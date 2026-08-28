import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { RecordingSession, TextChunk, ChunkStatus } from "../types";
import { mapIndexedDbError } from "../errors";

// ============================================================================
// IndexedDB schema + typed CRUD layer. This IS the durability boundary:
// every text chunk lands here BEFORE anything touches the network, so a
// crash / refresh / offline period never loses data — the sync engine just
// resumes from whatever is still `pending` next time it runs.
//
// Requires: npm install idb
// ============================================================================

const DB_NAME = "aloud-voice-db";
const DB_VERSION = 1;
const CHUNKS_STORE = "chunks";
const SESSIONS_STORE = "sessions";

interface AloudDbSchema extends DBSchema {
  [CHUNKS_STORE]: {
    key: string; // chunk.id
    value: TextChunk;
    indexes: {
      "by-session": string; // sessionId
      "by-status": ChunkStatus;
      "by-session-status": [string, ChunkStatus];
    };
  };
  [SESSIONS_STORE]: {
    key: string; // session.id
    value: RecordingSession;
  };
}

let dbPromise: Promise<IDBPDatabase<AloudDbSchema>> | null = null;

function getDb(): Promise<IDBPDatabase<AloudDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<AloudDbSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        const chunkStore = db.createObjectStore(CHUNKS_STORE, { keyPath: "id" });
        chunkStore.createIndex("by-session", "sessionId");
        chunkStore.createIndex("by-status", "status");
        chunkStore.createIndex("by-session-status", ["sessionId", "status"]);

        db.createObjectStore(SESSIONS_STORE, { keyPath: "id" });
      },
    }).catch((err) => {
      dbPromise = null;
      throw mapIndexedDbError(err);
    });
  }
  return dbPromise;
}

// ---- Sessions ---------------------------------------------------------------

export async function createSession(id: string): Promise<RecordingSession> {
  const now = Date.now();
  const session: RecordingSession = {
    id,
    status: "recording",
    createdAt: now,
    updatedAt: now,
    chunkCount: 0,
    syncedChunkCount: 0,
  };
  try {
    const db = await getDb();
    await db.put(SESSIONS_STORE, session);
    return session;
  } catch (err) {
    throw mapIndexedDbError(err);
  }
}

export async function updateSessionStatus(
  id: string,
  status: RecordingSession["status"]
): Promise<void> {
  try {
    const db = await getDb();
    const session = await db.get(SESSIONS_STORE, id);
    if (!session) return;
    session.status = status;
    session.updatedAt = Date.now();
    if (status === "completed") session.completedAt = Date.now();
    await db.put(SESSIONS_STORE, session);
  } catch (err) {
    throw mapIndexedDbError(err);
  }
}

export async function getSession(id: string): Promise<RecordingSession | undefined> {
  try {
    const db = await getDb();
    return await db.get(SESSIONS_STORE, id);
  } catch (err) {
    throw mapIndexedDbError(err);
  }
}

/** Sessions that were left in "recording" state — e.g. tab crashed / closed mid-session. */
export async function getIncompleteSessions(): Promise<RecordingSession[]> {
  try {
    const db = await getDb();
    const all = await db.getAll(SESSIONS_STORE);
    return all.filter((s) => s.status !== "completed");
  } catch (err) {
    throw mapIndexedDbError(err);
  }
}

// ---- Chunks -------------------------------------------------------------------

export async function putChunk(chunk: TextChunk): Promise<void> {
  try {
    const db = await getDb();
    const tx = db.transaction([CHUNKS_STORE, SESSIONS_STORE], "readwrite");
    await tx.objectStore(CHUNKS_STORE).put(chunk);

    const session = await tx.objectStore(SESSIONS_STORE).get(chunk.sessionId);
    if (session) {
      session.chunkCount += 1;
      session.updatedAt = Date.now();
      await tx.objectStore(SESSIONS_STORE).put(session);
    }
    await tx.done;
  } catch (err) {
    throw mapIndexedDbError(err);
  }
}

export async function updateChunk(
  id: string,
  patch: Partial<Pick<TextChunk, "status" | "retryCount" | "lastError">>
): Promise<void> {
  try {
    const db = await getDb();
    const tx = db.transaction([CHUNKS_STORE, SESSIONS_STORE], "readwrite");
    const store = tx.objectStore(CHUNKS_STORE);
    const chunk = await store.get(id);
    if (!chunk) {
      await tx.done;
      return;
    }

    const wasSynced = chunk.status === "synced";
    Object.assign(chunk, patch, { updatedAt: Date.now() });
    await store.put(chunk);

    if (!wasSynced && chunk.status === "synced") {
      const session = await tx.objectStore(SESSIONS_STORE).get(chunk.sessionId);
      if (session) {
        session.syncedChunkCount += 1;
        session.updatedAt = Date.now();
        await tx.objectStore(SESSIONS_STORE).put(session);
      }
    }
    await tx.done;
  } catch (err) {
    throw mapIndexedDbError(err);
  }
}

/** Chunks not yet confirmed on S3, oldest first — this is the sync engine's work queue. */
export async function getPendingChunks(limit = 50): Promise<TextChunk[]> {
  try {
    const db = await getDb();
    const pending = await db.getAllFromIndex(CHUNKS_STORE, "by-status", "pending");
    const failed = await db.getAllFromIndex(CHUNKS_STORE, "by-status", "failed");
    return [...pending, ...failed]
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
      .slice(0, limit);
  } catch (err) {
    throw mapIndexedDbError(err);
  }
}

export async function getChunksBySession(sessionId: string): Promise<TextChunk[]> {
  try {
    const db = await getDb();
    const chunks = await db.getAllFromIndex(CHUNKS_STORE, "by-session", sessionId);
    return chunks.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  } catch (err) {
    throw mapIndexedDbError(err);
  }
}

export async function getSyncStats(sessionId: string): Promise<Record<ChunkStatus, number>> {
  const chunks = await getChunksBySession(sessionId);
  return chunks.reduce(
    (acc, c) => {
      acc[c.status]++;
      return acc;
    },
    { pending: 0, syncing: 0, synced: 0, failed: 0 } as Record<ChunkStatus, number>
  );
}
