# Aloud Voice Capture Service (frontend + S3 only)

Production-oriented frontend service: mic → VAD (noise filtering) → speech-to-text
→ durable IndexedDB write → decoupled background sync to S3 via presigned URLs.

No AI/server code here — the one seam that touches your backend is
`src/sync/exampleApiClient.ts` (fetching a presigned URL). Replace it with your
real endpoint call; everything else is self-contained.

## Install

```bash
npm install idb uuid
npm install -D @types/uuid
```

## Architecture (outbox pattern)

```
 mic ──▶ VoiceActivityDetector (silence/noise filter, own getUserMedia stream)
 mic ──▶ SpeechToTextService (Web Speech API, own internal mic capture)
              │
              ▼
      SessionRecorder (buffers text until VAD marks a pause)
              │
              ▼
        IndexedDB (durable — "chunks" store, status: pending/syncing/synced/failed)
              │
              │  (fully decoupled — separate interval-driven process)
              ▼
          SyncEngine ──▶ presigned URL from your backend ──▶ PUT to S3
```

Recording and syncing never block each other. If the network dies mid-session,
chunks keep piling up in IndexedDB as `pending`; the moment `SyncEngine` sees
the `online` event (or its next poll tick) it resumes exactly where it left
off. Nothing is deleted from IndexedDB until S3 confirms the PUT succeeded.

## Files

| File | Responsibility |
|---|---|
| `src/audio/vad.ts` | RMS-based voice activity detection (silence/noise filtering) |
| `src/stt/speechToText.ts` | Web Speech API wrapper, auto-restarts on Chrome's session drops |
| `src/audio/sessionRecorder.ts` | Buffers STT text, flushes a `TextChunk` to IndexedDB on each VAD pause |
| `src/db/db.ts` | IndexedDB schema + CRUD (`idb` library) |
| `src/sync/syncEngine.ts` | Background poller: reads pending chunks, uploads with bounded concurrency |
| `src/sync/s3Uploader.ts` | The actual presigned PUT, with retry+backoff |
| `src/sync/networkMonitor.ts` | online/offline detection |
| `src/sync/exampleApiClient.ts` | **Replace this** — your backend call for the presigned URL |
| `src/errors/index.ts` | Typed exception hierarchy + mapXxx translators, same pattern as your backend |
| `src/utils/retry.ts` | Generic exponential backoff + jitter (`withRetry`) |
| `src/hooks/useVoiceRecorder.ts` | React hook wiring it all together for a Next.js client component |
| `examples/RecorderPanel.tsx` | Minimal usage example |

## Your backend's job (not included)

One endpoint:

```
POST /api/voice-chunks/presign
body: { sessionId, chunkId, sequenceNumber, contentType: "application/json" }
→ { uploadUrl, objectKey, requiredHeaders?, expiresAt }
```

Generate an S3 `PutObject` presigned URL scoped to something like
`sessions/{sessionId}/chunks/{sequenceNumber}-{chunkId}.json`, short expiry
(a few minutes is fine — the uploader fetches a fresh one on every retry).

## Important browser caveats (read before shipping)

1. **Web Speech API support**: Chrome/Edge only (desktop + Android). Safari
   and Firefox don't implement `SpeechRecognition`. `isSpeechRecognitionSupported()`
   lets you show a fallback message. If you need cross-browser STT, that's a
   server-side swap — only `speechToText.ts` needs to change.
2. **Where transcription happens**: Chrome's continuous recognition is backed
   by Google's speech service, not fully on-device. It is *not* a call to your
   own backend, but it is a third-party network dependency — worth knowing for
   your privacy copy.
3. **VAD runs on a second mic stream**: `SpeechRecognition` doesn't accept a
   custom `MediaStream`, so VAD opens its own `getUserMedia()` for metering.
   Both need mic permission but the browser only prompts once.
4. **`continuous: true` sessions die periodically** in Chrome (undocumented,
   roughly every 60s of silence or on network blips). The wrapper
   auto-restarts transparently while `active` — no data is lost since flushed
   chunks are already in IndexedDB.
5. **IndexedDB storage quota**: text-only chunks are tiny, so this isn't a
   practical concern at normal session lengths, but very long-running,
   never-synced sessions (e.g. permanently offline device) could theoretically
   hit quota. `mapIndexedDbError` already surfaces `QuotaExceededError` as a
   typed `DbWriteException` if you want to surface a warning in the UI.

## Tuning VAD

```ts
new SessionRecorder(events, {
  silenceThreshold: 0.02,     // raise if background noise triggers false "speech"
  silenceDurationMs: 900,     // how long a pause must be to end a chunk
  minSpeechDurationMs: 250,   // filters out coughs/clicks
});
```
