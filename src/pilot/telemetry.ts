/**
 * Tile request & FPS telemetry for the ?debug overlay.
 * Counts requests to Google 3D Tiles hosts (root.json vs tile fetches) without
 * ever logging or storing API keys, tokens, or full query strings.
 */

export type PilotTelemetrySnapshot = {
  rootLoads: number;
  tileRequests: number;
  tilesetLoadedTiles: number;
  fps: number;
  elapsedSec: number;
};

const TILE_HOSTS = new Set(["tile.googleapis.com", "assets.ion.cesium.com"]);
const MAX_SEEN_RESOURCE_ENTRIES = 2000;

export class PilotTelemetry {
  private rootLoads = 0;
  private tileRequests = 0;
  private tilesetLoadedTiles = 0;
  private readonly startTimeMs = performance.now();
  private frameTimes: number[] = [];
  private fps = 0;
  private installed = false;
  private seenResourceEntries = new Set<string>();

  install(): void {
    if (this.installed || typeof window === "undefined") return;
    this.installed = true;

    // 1. Wrap window.fetch to observe main-thread tile requests accurately
    const originalFetch = window.fetch.bind(window);
    window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      try {
        const rawUrl =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        this.recordUrl(rawUrl);
      } catch {
        // Never interfere with fetch
      }
      return originalFetch(input, init);
    }) as typeof window.fetch;

    // 2. Also observe XHR if Cesium falls back to XHR
    const origOpen = XMLHttpRequest.prototype.open;
    const record = (raw: string) => this.recordUrl(raw);
    XMLHttpRequest.prototype.open = function (
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null
    ) {
      try {
        record(typeof url === "string" ? url : url.href);
      } catch {
        // ignore
      }
      return origOpen.call(this, method, url, async ?? true, username, password);
    };

    // 3. Observe PerformanceResourceTiming for any worker-initiated requests not caught by main-thread fetch
    if (typeof PerformanceObserver !== "undefined") {
      try {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const key = `${entry.startTime.toFixed(2)}:${entry.name.split("?")[0]}`;
            if (!this.seenResourceEntries.has(key)) {
              this.seenResourceEntries.add(key);
              if (this.seenResourceEntries.size > MAX_SEEN_RESOURCE_ENTRIES) {
                const oldest = this.seenResourceEntries.values().next().value;
                if (oldest !== undefined) {
                  this.seenResourceEntries.delete(oldest);
                }
              }
              // Only count if initiatorType wasn't already counted by fetch/xmlhttprequest
              const res = entry as PerformanceResourceTiming;
              if (res.initiatorType !== "fetch" && res.initiatorType !== "xmlhttprequest") {
                this.recordUrl(entry.name);
              }
            }
          }
        });
        obs.observe({ type: "resource", buffered: false });
      } catch {
        // PerformanceObserver optional
      }
    }
  }

  private recordUrl(rawUrl: string): void {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl, window.location.href);
    } catch {
      return;
    }
    if (!TILE_HOSTS.has(parsed.hostname)) return;

    const pathname = parsed.pathname.toLowerCase();
    if (parsed.hostname === "tile.googleapis.com") {
      this.tileRequests += 1;
      if (pathname.includes("root.json")) {
        this.rootLoads += 1;
      }
    }
  }

  recordTileLoadEvent(): void {
    this.tilesetLoadedTiles += 1;
  }

  recordFrame(nowMs: number = performance.now()): void {
    this.frameTimes.push(nowMs);
    const cutoff = nowMs - 1000;
    while (this.frameTimes.length > 0 && this.frameTimes[0] < cutoff) {
      this.frameTimes.shift();
    }
    if (this.frameTimes.length >= 2) {
      const spanMs = this.frameTimes[this.frameTimes.length - 1] - this.frameTimes[0];
      this.fps = spanMs > 0 ? ((this.frameTimes.length - 1) * 1000) / spanMs : 0;
    }
  }

  snapshot(): PilotTelemetrySnapshot {
    return {
      rootLoads: this.rootLoads,
      tileRequests: this.tileRequests,
      tilesetLoadedTiles: this.tilesetLoadedTiles,
      fps: Math.round(this.fps * 10) / 10,
      elapsedSec: Math.round((performance.now() - this.startTimeMs) / 100) / 10
    };
  }
}
