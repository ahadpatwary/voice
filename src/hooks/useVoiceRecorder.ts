"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SessionRecorder } from "../audio/sessionRecorder";
import { SyncEngine } from "../sync/syncEngine";
import * as db from "../db/db";
import type { PresignedUrlClient, SyncEngineStats, TextChunk } from "../types";
import type { RecordingException, SttException } from "../errors";

export interface UseVoiceRecorderOptions {
  presignedUrlClient: PresignedUrlClient;
  lang?: string;
}

export interface UseVoiceRecorderState {
  sessionId: string | null;
  isRecording: boolean;
  isSpeaking: boolean;
  interimText: string;
  chunks: TextChunk[];
  syncStats: SyncEngineStats | null;
  error: string | null;
}

export interface UseVoiceRecorderApi extends UseVoiceRecorderState {
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

/**
 * Drop this into a client component:
 *
 *   const recorder = useVoiceRecorder({ presignedUrlClient: myApiClient });
 *   <button onClick={recorder.start}>Start</button>
 *   <button onClick={recorder.stop}>Stop</button>
 */
export function useVoiceRecorder({
  presignedUrlClient,
  lang = "en-US",
}: UseVoiceRecorderOptions): UseVoiceRecorderApi {
  const recorderRef = useRef<SessionRecorder | null>(null);
  const syncEngineRef = useRef<SyncEngine | null>(null);

  const [state, setState] = useState<UseVoiceRecorderState>({
    sessionId: null,
    isRecording: false,
    isSpeaking: false,
    interimText: "",
    chunks: [],
    syncStats: null,
    error: null,
  });

  // The sync engine is independent of recording lifecycle by design — start
  // it once on mount so it can keep flushing leftovers from a previous
  // session even before the user hits "record" again.
  useEffect(() => {
    const engine = new SyncEngine({
      presignedUrlClient,
      onStatsChange: (syncStats) => setState((s) => ({ ...s, syncStats })),
    });
    engine.start();
    syncEngineRef.current = engine;

    // Resume any session left in "recording" state from a crashed/closed tab —
    // its chunks are already `pending` in IndexedDB and will sync normally;
    // we just surface it so the UI can tell the user.
    void db.getIncompleteSessions();

    return () => engine.stop();
  }, [presignedUrlClient]);

  const start = useCallback(async () => {
    setState((s) => ({ ...s, error: null }));

    const recorder = new SessionRecorder(
      {
        onChunkSaved: (chunk) => {
          setState((s) => ({ ...s, chunks: [...s.chunks, chunk], interimText: "" }));
          syncEngineRef.current?.notifyNewChunk();
        },
        onInterimText: (interimText) => setState((s) => ({ ...s, interimText })),
        onSpeakingChange: (isSpeaking) => setState((s) => ({ ...s, isSpeaking })),
        onError: (error: RecordingException | SttException) =>
          setState((s) => ({ ...s, error: error.message })),
      },
      undefined,
      lang
    );

    try {
      const sessionId = await recorder.start();
      recorderRef.current = recorder;
      setState((s) => ({ ...s, sessionId, isRecording: true, chunks: [] }));
    } catch (err) {
      setState((s) => ({
        ...s,
        error: err instanceof Error ? err.message : "Failed to start recording",
      }));
    }
  }, [lang]);

  const stop = useCallback(async () => {
    await recorderRef.current?.stop();
    recorderRef.current = null;
    setState((s) => ({ ...s, isRecording: false, isSpeaking: false }));
  }, []);

  return { ...state, start, stop };
}
