export function connectWorker(invoke, dispose) {
  const controller = new AbortController();
  let writes = Promise.resolve();
  let onDisconnect;
  let closing;

  function stop() {
    return closing ??= (async () => {
      controller.abort();
      try { await dispose(); } finally { onDisconnect?.(); }
    })();
  }
  function call(body) {
    return invoke(body, AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]));
  }

  return {
    listen(onLine, onClose) {
      onDisconnect = onClose;
      void (async () => {
        let cursor = 0;
        while (!controller.signal.aborted) {
          const page = await call({ operation: 'events', after: cursor });
          cursor = page.cursor;
          for (const line of page.events) onLine(line);
          if (page.closed) break;
        }
      })().catch(() => {}).finally(stop);
    },
    write(message) {
      if (!controller.signal.aborted) {
        writes = writes.then(() => call({ operation: 'write', message })).catch(stop);
      }
    },
    stop,
  };
}
