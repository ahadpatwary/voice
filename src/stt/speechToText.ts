import {
  SttNotSupportedException,
  mapSpeechRecognitionError,
  type SttException,
} from "../errors";

// ============================================================================
// Client-side (browser-native) speech-to-text via the Web Speech API.
//
// IMPORTANT — read before wiring into a production session:
//   1. Support: Chrome / Edge (desktop + Android) only, as of now. Safari and
//      Firefox do not ship SpeechRecognition. Feature-detect and show a
//      fallback UI ("your browser doesn't support live transcription") —
//      isSpeechRecognitionSupported() below does this.
//   2. Where the audio actually goes: `continuous` recognition in Chrome is
//      backed by Google's speech servers, not processed fully on-device.
//      This is *not* a call to Abdul's own backend/AI — it's the browser
//      vendor's built-in service — but it is still a third-party network
//      call. If that's not acceptable for the product's privacy story, this
//      module is the one and only place that needs to change (swap for a
//      server-driven STT service later without touching DB/sync code).
//   3. `continuous: true` sessions in Chrome silently die after several
//      minutes of use (undocumented, empirically ~60s of silence or network
//      hiccups). This wrapper auto-restarts on `end`/`network` as long as
//      the session is still marked active, so long sessions keep working.
// ============================================================================

interface SpeechRecognitionAlternative {
  transcript: string;
  confidence: number;
}
interface SpeechRecognitionResultLike {
  readonly length: number;
  readonly isFinal: boolean;
  [index: number]: SpeechRecognitionAlternative;
}
interface SpeechRecognitionEventLike extends Event {
  readonly resultIndex: number;
  readonly results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionErrorEventLike extends Event {
  readonly error: string;
}
interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export interface TranscriptSegment {
  text: string;
  isFinal: boolean;
  timestamp: number;
}

export type SttListener =
  | { type: "segment"; segment: TranscriptSegment }
  | { type: "error"; error: SttException };

export class SpeechToTextService {
  private recognition: SpeechRecognitionLike | null = null;
  private active = false;
  private readonly listeners = new Set<(event: SttListener) => void>();
  private readonly lang: string;

  constructor(lang = "en-US") {
    this.lang = lang;
  }

  on(listener: (event: SttListener) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: SttListener): void {
    for (const listener of this.listeners) listener(event);
  }

  start(): void {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      this.emit({ type: "error", error: new SttNotSupportedException() });
      return;
    }

    this.active = true;
    this.recognition = new Ctor();
    this.recognition.continuous = true;
    this.recognition.interimResults = true;
    this.recognition.lang = this.lang;

    this.recognition.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result[0]?.transcript?.trim();
        if (!text) continue;
        this.emit({
          type: "segment",
          segment: { text, isFinal: result.isFinal, timestamp: Date.now() },
        });
      }
    };

    this.recognition.onerror = (event) => {
      const mapped = mapSpeechRecognitionError(event.error);
      if (mapped) this.emit({ type: "error", error: mapped });
    };

    // Chrome tears down `continuous` sessions periodically — restart
    // transparently while the caller still wants us active.
    this.recognition.onend = () => {
      if (this.active) {
        try {
          this.recognition?.start();
        } catch {
          // start() throws if called while already starting — safe to ignore,
          // the browser will fire onend again shortly if it truly stopped.
        }
      }
    };

    this.recognition.start();
  }

  stop(): void {
    this.active = false;
    this.recognition?.stop();
    this.recognition = null;
  }
}
