import { v4 as uuidv4 } from "uuid";
import { VoiceActivityDetector, DEFAULT_VAD_CONFIG } from "./vad";
import { SpeechToTextService, isSpeechRecognitionSupported } from "../stt/speechToText";
import * as db from "../db/db";
import type { TextChunk, VadConfig } from "../types";
import type { RecordingException, SttException } from "../errors";

// ============================================================================
// SessionRecorder — the writer half of the outbox pattern.
//
// Flow: STT streams interim/final transcript segments while VAD independently
// watches for speech pauses. We buffer text until VAD says "speech-end" (a
// real pause, filtered for min duration = ignores noise blips), then flush
// the buffered text as one durable TextChunk into IndexedDB and bump the
// sequence number. The sync engine picks it up from there — this class never
// touches the network.
// ============================================================================

export interface SessionRecorderEvents {
  onChunkSaved?: (chunk: TextChunk) => void;
  onInterimText?: (text: string) => void;
  onSpeakingChange?: (speaking: boolean) => void;
  onError?: (error: RecordingException | SttException) => void;
}

export class SessionRecorder {
  private vad: VoiceActivityDetector | null = null;
  private stt: SpeechToTextService | null = null;
  private sessionId: string | null = null;
  private sequenceNumber = 0;

  private bufferedText = "";
  private bufferStartedAt = 0;
  private unsubscribers: Array<() => void> = [];

  constructor(
    private readonly events: SessionRecorderEvents = {},
    private readonly vadConfig: Partial<VadConfig> = DEFAULT_VAD_CONFIG,
    private readonly lang = "en-US"
  ) {}

  async start(existingSessionId?: string): Promise<string> {
    if (!isSpeechRecognitionSupported()) {
      throw new Error(
        "This browser does not support live speech recognition (Chrome/Edge only)."
      );
    }

    this.sessionId = existingSessionId ?? uuidv4();
    await db.createSession(this.sessionId);

    this.vad = new VoiceActivityDetector(this.vadConfig);
    this.stt = new SpeechToTextService(this.lang);

    this.unsubscribers.push(
      this.vad.on((event) => {
        if (event.type === "speech-start") {
          this.bufferStartedAt = event.timestamp;
          this.events.onSpeakingChange?.(true);
        } else if (event.type === "speech-end") {
          this.events.onSpeakingChange?.(false);
          void this.flushBufferedChunk(event.timestamp);
        }
      })
    );

    this.unsubscribers.push(
      this.stt.on((event) => {
        if (event.type === "segment") {
          if (event.segment.isFinal) {
            this.bufferedText = `${this.bufferedText} ${event.segment.text}`.trim();
          }
          this.events.onInterimText?.(
            event.segment.isFinal ? this.bufferedText : event.segment.text
          );
        } else if (event.type === "error") {
          this.events.onError?.(event.error);
        }
      })
    );

    await this.vad.start();
    this.stt.start();

    return this.sessionId;
  }

  /** Manually force-flush whatever's buffered — call this from stop() too. */
  private async flushBufferedChunk(endedAt: number): Promise<void> {
    const text = this.bufferedText.trim();
    this.bufferedText = "";
    if (!text || !this.sessionId) return;

    const now = Date.now();
    const chunk: TextChunk = {
      id: uuidv4(),
      sessionId: this.sessionId,
      sequenceNumber: this.sequenceNumber++,
      text,
      startedAt: this.bufferStartedAt || now,
      endedAt: endedAt || now,
      status: "pending",
      retryCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    await db.putChunk(chunk);
    this.events.onChunkSaved?.(chunk);
  }

  async stop(): Promise<void> {
    // Capture whatever's still buffered as a final chunk before tearing down.
    await this.flushBufferedChunk(Date.now());

    this.stt?.stop();
    this.vad?.stop();
    this.unsubscribers.forEach((unsub) => unsub());
    this.unsubscribers = [];

    if (this.sessionId) {
      await db.updateSessionStatus(this.sessionId, "completed");
    }

    this.stt = null;
    this.vad = null;
  }

  get currentSessionId(): string | null {
    return this.sessionId;
  }
}
