// ============================================================================
// Domain exception hierarchy — mirrors the backend convention:
// base class per domain + mapXxx() translators that convert raw browser/DOM
// exceptions into typed, loggable, UI-safe errors.
// ============================================================================

export abstract class AppException extends Error {
  abstract readonly code: string;
  readonly cause?: unknown;

  protected constructor(message: string, cause?: unknown) {
    super(message);
    this.name = new.target.name;
    this.cause = cause;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

// ---- Recording / microphone -----------------------------------------------

export abstract class RecordingException extends AppException {}

export class MicPermissionDeniedException extends RecordingException {
  readonly code = "MIC_PERMISSION_DENIED";
  constructor(cause?: unknown) {
    super("Microphone permission was denied by the user or browser.", cause);
  }
}

export class MicUnavailableException extends RecordingException {
  readonly code = "MIC_UNAVAILABLE";
  constructor(cause?: unknown) {
    super("No microphone device is available.", cause);
  }
}

export class RecorderStateException extends RecordingException {
  readonly code = "RECORDER_INVALID_STATE";
  constructor(message: string, cause?: unknown) {
    super(message, cause);
  }
}

/** Translates a getUserMedia() DOMException into a typed RecordingException. */
export function mapGetUserMediaError(err: unknown): RecordingException {
  if (err instanceof DOMException) {
    switch (err.name) {
      case "NotAllowedError":
      case "SecurityError":
        return new MicPermissionDeniedException(err);
      case "NotFoundError":
      case "OverconstrainedError":
        return new MicUnavailableException(err);
      default:
        return new MicUnavailableException(err);
    }
  }
  return new MicUnavailableException(err);
}

// ---- Speech-to-text ---------------------------------------------------------

export abstract class SttException extends AppException {}

export class SttNotSupportedException extends SttException {
  readonly code = "STT_NOT_SUPPORTED";
  constructor() {
    super("SpeechRecognition API is not supported in this browser.");
  }
}

export class SttAbortedException extends SttException {
  readonly code = "STT_ABORTED";
  constructor(cause?: unknown) {
    super("Speech recognition was aborted.", cause);
  }
}

export class SttNetworkException extends SttException {
  readonly code = "STT_NETWORK_ERROR";
  constructor(cause?: unknown) {
    super("Speech recognition failed due to a network error.", cause);
  }
}

/** Translates a SpeechRecognitionErrorEvent.error into a typed SttException. */
export function mapSpeechRecognitionError(errorType: string): SttException | null {
  switch (errorType) {
    case "aborted":
      return new SttAbortedException(errorType);
    case "network":
      return new SttNetworkException(errorType);
    case "no-speech":
      // Not a real error — recognizer just heard nothing in the window. Caller ignores this.
      return null;
    default:
      return new SttAbortedException(errorType);
  }
}

// ---- IndexedDB ---------------------------------------------------------------

export abstract class DbException extends AppException {}

export class DbOpenException extends DbException {
  readonly code = "DB_OPEN_FAILED";
  constructor(cause?: unknown) {
    super("Failed to open IndexedDB database.", cause);
  }
}

export class DbWriteException extends DbException {
  readonly code = "DB_WRITE_FAILED";
  constructor(cause?: unknown) {
    super("Failed to write to IndexedDB.", cause);
  }
}

export class DbReadException extends DbException {
  readonly code = "DB_READ_FAILED";
  constructor(cause?: unknown) {
    super("Failed to read from IndexedDB.", cause);
  }
}

export function mapIndexedDbError(err: unknown): DbException {
  if (err instanceof DOMException) {
    if (err.name === "QuotaExceededError") {
      return new DbWriteException(err);
    }
  }
  return err instanceof Error && /read/i.test(err.message)
    ? new DbReadException(err)
    : new DbWriteException(err);
}

// ---- Sync / S3 -----------------------------------------------------------------

export abstract class SyncException extends AppException {}

export class PresignedUrlException extends SyncException {
  readonly code = "PRESIGNED_URL_FAILED";
  constructor(cause?: unknown) {
    super("Failed to obtain a presigned upload URL.", cause);
  }
}

export class S3UploadException extends SyncException {
  readonly code = "S3_UPLOAD_FAILED";
  readonly httpStatus?: number;
  constructor(message: string, httpStatus?: number, cause?: unknown) {
    super(message, cause);
    this.httpStatus = httpStatus;
  }
}

export class S3UploadUrlExpiredException extends SyncException {
  readonly code = "S3_UPLOAD_URL_EXPIRED";
  constructor(cause?: unknown) {
    super("The presigned URL expired before the upload completed.", cause);
  }
}

export function mapS3UploadError(status: number, statusText: string): SyncException {
  if (status === 403 || status === 400) {
    return new S3UploadUrlExpiredException(`${status} ${statusText}`);
  }
  return new S3UploadException(`S3 upload failed: ${status} ${statusText}`, status);
}
