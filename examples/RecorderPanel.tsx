"use client";

import { useMemo } from "react";
import { useVoiceRecorder } from "../src/hooks/useVoiceRecorder";
import { ApiPresignedUrlClient } from "../src/sync/exampleApiClient";

export default function RecorderPanel() {
  // Memoize so the SyncEngine (started inside the hook) isn't torn down and
  // rebuilt on every render.
  const presignedUrlClient = useMemo(
    () => new ApiPresignedUrlClient(process.env.NEXT_PUBLIC_API_BASE_URL ?? ""),
    []
  );

  const recorder = useVoiceRecorder({ presignedUrlClient, lang: "en-US" });

  return (
    <div className="space-y-4 p-6">
      <div className="flex items-center gap-3">
        <button
          onClick={recorder.isRecording ? recorder.stop : recorder.start}
          className="rounded-md bg-black px-4 py-2 text-white"
        >
          {recorder.isRecording ? "Stop" : "Start Speaking"}
        </button>
        {recorder.isRecording && (
          <span className={recorder.isSpeaking ? "text-green-600" : "text-gray-400"}>
            {recorder.isSpeaking ? "● speaking" : "○ silence"}
          </span>
        )}
      </div>

      {recorder.error && <p className="text-red-600">{recorder.error}</p>}

      <p className="min-h-6 text-gray-500 italic">{recorder.interimText}</p>

      <ul className="space-y-1">
        {recorder.chunks.map((chunk) => (
          <li key={chunk.id} className="text-sm">
            <span className="text-gray-400">#{chunk.sequenceNumber}</span> {chunk.text}
          </li>
        ))}
      </ul>

      {recorder.syncStats && (
        <div className="text-xs text-gray-500">
          {recorder.syncStats.isOnline ? "online" : "offline"} · pending{" "}
          {recorder.syncStats.pending} · failed {recorder.syncStats.failed}
        </div>
      )}
    </div>
  );
}
