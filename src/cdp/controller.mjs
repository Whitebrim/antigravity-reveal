import { createCdpPortProber } from './port-probe.mjs';
import { cdpEvaluate } from './ws-client.mjs';

/**
 * Periodically discovers Antigravity Hub & IDE chat CDP targets, injects/renews
 * the page hook in memory, and disposes cleanly on shutdown.
 *
 * @param {{
 *   buildInstallExpression: () => string,
 *   buildDisposeExpression: () => string,
 *   pollIntervalMs?: number,
 *   cdpTimeoutMs?: number,
 *   prober?: { discoverTargets: () => Promise<{ livePorts: any[], staleFiles: any[], targets: any[] }> },
 *   evaluateFn?: typeof cdpEvaluate,
 *   logger?: { warn?: Function, error?: Function },
 * }} options
 */
export function createCdpController(options) {
  const {
    buildInstallExpression,
    buildDisposeExpression,
    pollIntervalMs = 3000,
    cdpTimeoutMs = 3500,
    prober = createCdpPortProber(),
    evaluateFn = cdpEvaluate,
    logger = null,
  } = options;

  let timer = null;
  let running = false;
  let inFlight = null;
  const activeWsUrls = new Set();
  const lastStatus = {
    livePorts: [],
    staleFiles: [],
    injectedTargets: 0,
    lastSyncAt: 0,
  };

  async function syncOnce() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const { livePorts, staleFiles, targets } = await prober.discoverTargets();
        lastStatus.livePorts = livePorts;
        lastStatus.staleFiles = staleFiles;

        const expr = buildInstallExpression();
        const currentSet = new Set();
        let injectedCount = 0;

        for (const target of targets) {
          currentSet.add(target.wsUrl);
          try {
            const res = await evaluateFn(target.wsUrl, expr, { timeoutMs: cdpTimeoutMs });
            if (res && res.active) {
              activeWsUrls.add(target.wsUrl);
              injectedCount += 1;
            }
          } catch (err) {
            activeWsUrls.delete(target.wsUrl);
            logger?.warn?.(`[antigravity-reveal] CDP inject failed for ${target.url}: ${err?.message || err}`);
          }
        }

        // Prune closed targets
        for (const wsUrl of [...activeWsUrls]) {
          if (!currentSet.has(wsUrl)) {
            activeWsUrls.delete(wsUrl);
          }
        }

        lastStatus.injectedTargets = injectedCount;
        lastStatus.lastSyncAt = Date.now();
        return { ...lastStatus };
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function start() {
    if (running) return;
    running = true;
    void syncOnce();
    timer = setInterval(() => {
      if (!running) return;
      void syncOnce();
    }, pollIntervalMs);
    timer.unref?.();
  }

  async function stop() {
    running = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    const disposeExpr = buildDisposeExpression();
    const targets = [...activeWsUrls];
    activeWsUrls.clear();
    await Promise.allSettled(
      targets.map((wsUrl) =>
        evaluateFn(wsUrl, disposeExpr, { timeoutMs: 1200 }).catch(() => undefined)
      )
    );
  }

  return {
    start,
    stop,
    syncOnce,
    getStatus: () => ({ ...lastStatus }),
  };
}
