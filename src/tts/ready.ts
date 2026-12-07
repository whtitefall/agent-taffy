import type { TtsProvider } from "./index.js";

/** Abort this caller's wait without canceling the shared service startup. */
export function waitFor<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => { cleanup(); reject(signal.reason); };
    signal.addEventListener("abort", onAbort, { once: true });
    // Keep both handlers attached even when already aborted: a later failure of
    // the background task must still be consumed, not become an unhandled error.
    pending.then(
      (result) => { cleanup(); resolve(result); },
      (error) => { cleanup(); reject(error); },
    );
    if (signal.aborted) onAbort();
  });
}

/** Gate each utterance on readiness while sharing concurrent startup attempts. */
export function withReadiness(provider: TtsProvider, ensureReady: () => Promise<void>): TtsProvider {
  const lifetime = new AbortController();
  let readiness: Promise<void> | null = null;

  function ready(): Promise<void> {
    if (!readiness) {
      let pending: Promise<void>;
      try { pending = Promise.resolve(ensureReady()); }
      catch (error) { pending = Promise.reject(error); }
      readiness = pending;
      const settled = () => { if (readiness === pending) readiness = null; };
      // Share only pending work. Later utterances can check a service that may
      // have stopped, and a failed startup can be retried by the next caller.
      void pending.then(settled, settled);
    }
    return readiness;
  }

  return {
    async synthesize(text, signal) {
      const active = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
      active.throwIfAborted();
      await waitFor(ready(), active);
      active.throwIfAborted();
      const result = await waitFor(provider.synthesize(text, active), active);
      active.throwIfAborted();
      return result;
    },
    dispose() {
      if (lifetime.signal.aborted) return;
      lifetime.abort(new DOMException("语音设置已经卸载", "AbortError"));
      provider.dispose?.();
    },
  };
}
