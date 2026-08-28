import type { VadConfig } from "../types";
import { RecorderStateException, mapGetUserMediaError } from "../errors";

// ============================================================================
// Lightweight RMS-based Voice Activity Detector.
//
// NOTE on browser reality: the Web Speech API (SpeechRecognition) does its
// own mic capture internally and does NOT accept a custom MediaStream — so
// this VAD runs on a *second*, independent getUserMedia() stream purely for
// local silence/noise metering + UI feedback + forcing chunk boundaries.
// It never touches the audio SpeechRecognition actually transcribes.
// ============================================================================

export const DEFAULT_VAD_CONFIG: VadConfig = {
  silenceThreshold: 0.02, // RMS amplitude, empirically reasonable for speech vs room noise
  silenceDurationMs: 900, // pause length that ends a "speech turn"
  minSpeechDurationMs: 250, // ignore blips shorter than this (clicks, coughs, key taps)
};

export type VadEvent =
  | { type: "speech-start"; timestamp: number }
  | { type: "speech-end"; timestamp: number; durationMs: number }
  | { type: "level"; rms: number };

export type VadListener = (event: VadEvent) => void;

export class VoiceActivityDetector {
  private audioContext: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private stream: MediaStream | null = null;
  private rafHandle: number | null = null;

  private isSpeaking = false;
  private speechStartedAt = 0;
  private silenceStartedAt: number | null = null;

  private readonly listeners = new Set<VadListener>();
  private readonly config: VadConfig;

  constructor(config: Partial<VadConfig> = {}) {
    this.config = { ...DEFAULT_VAD_CONFIG, ...config };
  }

  on(listener: VadListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: VadEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  async start(): Promise<void> {
    if (this.audioContext) {
      throw new RecorderStateException("VAD is already running.");
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      throw mapGetUserMediaError(err);
    }

    this.audioContext = new AudioContext();
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.8;

    this.source = this.audioContext.createMediaStreamSource(this.stream);
    this.source.connect(this.analyser);

    this.tick();
  }

  stop(): void {
    if (this.rafHandle !== null) {
      cancelAnimationFrame(this.rafHandle);
      this.rafHandle = null;
    }
    this.source?.disconnect();
    this.stream?.getTracks().forEach((track) => track.stop());
    void this.audioContext?.close();

    this.audioContext = null;
    this.analyser = null;
    this.source = null;
    this.stream = null;
    this.isSpeaking = false;
    this.silenceStartedAt = null;
  }

  private tick = (): void => {
    if (!this.analyser) return;

    const buffer = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buffer);

    let sumSquares = 0;
    for (let i = 0; i < buffer.length; i++) sumSquares += buffer[i] * buffer[i];
    const rms = Math.sqrt(sumSquares / buffer.length);

    this.emit({ type: "level", rms });

    const now = performance.now();
    const isLoudEnough = rms >= this.config.silenceThreshold;

    if (isLoudEnough) {
      this.silenceStartedAt = null;
      if (!this.isSpeaking) {
        this.isSpeaking = true;
        this.speechStartedAt = now;
        this.emit({ type: "speech-start", timestamp: now });
      }
    } else if (this.isSpeaking) {
      if (this.silenceStartedAt === null) {
        this.silenceStartedAt = now;
      } else if (now - this.silenceStartedAt >= this.config.silenceDurationMs) {
        const durationMs = now - this.speechStartedAt;
        this.isSpeaking = false;
        this.silenceStartedAt = null;
        if (durationMs >= this.config.minSpeechDurationMs) {
          this.emit({ type: "speech-end", timestamp: now, durationMs });
        }
      }
    }

    this.rafHandle = requestAnimationFrame(this.tick);
  };

  get speaking(): boolean {
    return this.isSpeaking;
  }
}
