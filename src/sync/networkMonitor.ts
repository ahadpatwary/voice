// ============================================================================
// Thin wrapper around navigator.onLine + online/offline events.
// navigator.onLine is a coarse signal (it can be wrong — e.g. connected to a
// LAN with no internet), so the sync engine treats it as a fast-path hint,
// not ground truth; real failures are still caught per-request and retried.
// ============================================================================

export type NetworkListener = (isOnline: boolean) => void;

export class NetworkMonitor {
  private readonly listeners = new Set<NetworkListener>();
  private started = false;

  private handleOnline = () => this.emit(true);
  private handleOffline = () => this.emit(false);

  start(): void {
    if (this.started || typeof window === "undefined") return;
    window.addEventListener("online", this.handleOnline);
    window.addEventListener("offline", this.handleOffline);
    this.started = true;
  }

  stop(): void {
    if (!this.started) return;
    window.removeEventListener("online", this.handleOnline);
    window.removeEventListener("offline", this.handleOffline);
    this.started = false;
  }

  on(listener: NetworkListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(isOnline: boolean): void {
    for (const listener of this.listeners) listener(isOnline);
  }

  get isOnline(): boolean {
    return typeof navigator === "undefined" ? true : navigator.onLine;
  }
}
