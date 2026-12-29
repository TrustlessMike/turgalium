import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  configureSafeGlobalHttpDispatcher,
  fetchWithTimeout,
} from '../src/lib/http.js';

const UNDICI_DISPATCHER_V2 = Symbol.for('undici.globalDispatcher.2');
const UNDICI_DISPATCHER_V1 = Symbol.for('undici.globalDispatcher.1');
const SAFE_H2_MARKER = Symbol.for('turgalium.undici.h2Disabled');

function readSymbolProp(target: object, description: string): unknown {
  for (const sym of Object.getOwnPropertySymbols(target)) {
    if (sym.description === description) {
      return (target as Record<symbol, unknown>)[sym];
    }
  }
  return undefined;
}

function getActiveGlobalDispatcher(): {
  symbol: symbol;
  dispatcher: Record<PropertyKey, unknown>;
} {
  const g = globalThis as unknown as Record<PropertyKey, unknown>;
  if (g[UNDICI_DISPATCHER_V2] && typeof g[UNDICI_DISPATCHER_V2] === 'object') {
    return {
      symbol: UNDICI_DISPATCHER_V2,
      dispatcher: g[UNDICI_DISPATCHER_V2] as Record<PropertyKey, unknown>,
    };
  }
  assert.ok(
    g[UNDICI_DISPATCHER_V1] && typeof g[UNDICI_DISPATCHER_V1] === 'object',
    'Expected Node undici global dispatcher to be initialized'
  );
  return {
    symbol: UNDICI_DISPATCHER_V1,
    dispatcher: g[UNDICI_DISPATCHER_V1] as Record<PropertyKey, unknown>,
  };
}

test('importing src/lib/http.ts automatically disables HTTP/2 on Node undici global dispatcher', () => {
  const { dispatcher } = getActiveGlobalDispatcher();
  const opts = readSymbolProp(dispatcher, 'options') as Record<string, unknown> | undefined;

  assert.equal(dispatcher.constructor?.name, 'Agent');
  assert.equal(opts?.allowH2, false, 'Expected undici global Agent options.allowH2 === false');
  assert.equal(dispatcher[SAFE_H2_MARKER], true);
});

test('configureSafeGlobalHttpDispatcher is idempotent and preserves existing dispatcher reference', () => {
  const { symbol, dispatcher: before } = getActiveGlobalDispatcher();

  const first = configureSafeGlobalHttpDispatcher();
  const second = configureSafeGlobalHttpDispatcher();
  const after = (globalThis as unknown as Record<PropertyKey, unknown>)[symbol];

  assert.equal(first.configured, true);
  assert.equal(first.alreadyConfigured, true);
  assert.equal(first.allowH2, false);
  assert.equal(first.reason, 'already_configured');

  assert.equal(second.configured, true);
  assert.equal(second.alreadyConfigured, true);
  assert.equal(second.allowH2, false);
  assert.equal(after, before, 'Idempotent calls must not replace the active Agent instance');
});

test('configureSafeGlobalHttpDispatcher replaces default Agent with allowH2: false while preserving safe options and syncing v1 wrapper', async () => {
  const { dispatcher: liveAgent } = getActiveGlobalDispatcher();
  const AgentCtor = liveAgent.constructor as new (opts?: Record<string, unknown>) => {
    closed?: boolean;
    close?: () => Promise<void>;
    [key: PropertyKey]: unknown;
  };

  const freshAgent = new AgentCtor({
    maxOrigins: 42,
    bodyTimeout: 12_000,
    connect: { timeout: 5_000 },
  });

  const liveV1 = (globalThis as unknown as Record<PropertyKey, unknown>)[UNDICI_DISPATCHER_V1] as
    | { constructor?: new (inner: unknown) => unknown }
    | undefined;
  const fakeGlobal: Record<PropertyKey, unknown> = {
    [UNDICI_DISPATCHER_V2]: freshAgent,
  };
  let initialV1Wrapper: unknown;
  if (
    liveV1 &&
    typeof liveV1.constructor === 'function' &&
    liveV1.constructor.name.includes('Dispatcher1Wrapper')
  ) {
    initialV1Wrapper = new liveV1.constructor(freshAgent);
    fakeGlobal[UNDICI_DISPATCHER_V1] = initialV1Wrapper;
  }

  const res = configureSafeGlobalHttpDispatcher({ globalObject: fakeGlobal });
  const replaced = fakeGlobal[UNDICI_DISPATCHER_V2] as {
    close?: () => Promise<void>;
    [key: PropertyKey]: unknown;
  };

  try {
    assert.equal(res.configured, true);
    assert.equal(res.alreadyConfigured, false);
    assert.equal(res.allowH2, false);
    assert.equal(res.reason, 'configured');
    assert.equal(res.dispatcherSymbol, 'undici.globalDispatcher.2');
    assert.notEqual(replaced, freshAgent);

    const nextOpts = readSymbolProp(replaced, 'options') as Record<string, unknown>;
    assert.equal(nextOpts.allowH2, false);
    assert.equal(nextOpts.maxOrigins, 42);
    assert.equal(nextOpts.bodyTimeout, 12_000);
    assert.deepEqual(nextOpts.connect, { timeout: 5_000, allowH2: false });

    // Replaced idle default agent should be closed gracefully
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(freshAgent.closed, true);

    // If Node exposes Dispatcher1Wrapper on .1, verify it was updated to wrap the new Agent
    if (initialV1Wrapper) {
      assert.notEqual(fakeGlobal[UNDICI_DISPATCHER_V1], initialV1Wrapper);
    }

    // Second call on same globalObject must be an idempotent no-op
    const res2 = configureSafeGlobalHttpDispatcher({ globalObject: fakeGlobal });
    assert.equal(res2.configured, true);
    assert.equal(res2.alreadyConfigured, true);
    assert.equal(res2.reason, 'already_configured');
    assert.equal(fakeGlobal[UNDICI_DISPATCHER_V2], replaced);
  } finally {
    await replaced?.close?.().catch(() => {});
    await freshAgent.close?.().catch(() => {});
  }
});

test('configureSafeGlobalHttpDispatcher supports legacy undici.globalDispatcher.1 fallback', async () => {
  const { dispatcher: liveAgent } = getActiveGlobalDispatcher();
  const AgentCtor = liveAgent.constructor as new (opts?: Record<string, unknown>) => {
    close?: () => Promise<void>;
    [key: PropertyKey]: unknown;
  };

  const legacyAgent = new AgentCtor({ maxOrigins: 16 });
  const fakeGlobal: Record<PropertyKey, unknown> = {
    [UNDICI_DISPATCHER_V1]: legacyAgent,
  };

  const res = configureSafeGlobalHttpDispatcher({ globalObject: fakeGlobal });
  const replaced = fakeGlobal[UNDICI_DISPATCHER_V1] as {
    close?: () => Promise<void>;
    [key: PropertyKey]: unknown;
  };

  try {
    assert.equal(res.configured, true);
    assert.equal(res.alreadyConfigured, false);
    assert.equal(res.dispatcherSymbol, 'undici.globalDispatcher.1');
    assert.equal(res.allowH2, false);
    const nextOpts = readSymbolProp(replaced, 'options') as Record<string, unknown>;
    assert.equal(nextOpts.allowH2, false);
    assert.equal(nextOpts.maxOrigins, 16);
  } finally {
    await replaced?.close?.().catch(() => {});
    await legacyAgent.close?.().catch(() => {});
  }
});

test('configureSafeGlobalHttpDispatcher is fail-safe for non-Node runtimes, custom dispatchers, and constructor errors', () => {
  // 1. Non-Node runtime (no undici symbols)
  const emptyRes = configureSafeGlobalHttpDispatcher({ globalObject: {} });
  assert.equal(emptyRes.configured, false);
  assert.equal(emptyRes.reason, 'no_undici_dispatcher');

  // 2. Custom dispatcher (e.g. MockAgent) must never be clobbered
  class MockAgent {
    custom = true;
  }
  const mock = new MockAgent();
  const mockGlobal: Record<PropertyKey, unknown> = { [UNDICI_DISPATCHER_V2]: mock };
  const customRes = configureSafeGlobalHttpDispatcher({ globalObject: mockGlobal });
  assert.equal(customRes.configured, false);
  assert.equal(customRes.reason, 'custom_dispatcher');
  assert.equal(customRes.constructorName, 'MockAgent');
  assert.equal(mockGlobal[UNDICI_DISPATCHER_V2], mock);

  // 3. Throwing Agent constructor is caught cleanly and never crashes startup
  class Agent {
    constructor(opts?: Record<string, unknown>) {
      if (opts) throw new Error('simulated ctor failure');
    }
  }
  const broken = new Agent();
  const errGlobal: Record<PropertyKey, unknown> = { [UNDICI_DISPATCHER_V2]: broken };
  const errRes = configureSafeGlobalHttpDispatcher({ globalObject: errGlobal });
  assert.equal(errRes.configured, false);
  assert.equal(errRes.reason, 'error');
  assert.match(errRes.error ?? '', /simulated ctor failure/);
  assert.equal(errGlobal[UNDICI_DISPATCHER_V2], broken);
});

test('concurrent aborted fetchWithTimeout calls stay healthy on HTTP/1.1-only undici dispatcher', async () => {
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  const versions = new Set<string>();
  const server = http.createServer((req, res) => {
    versions.add(req.httpVersion);
    if (req.url?.startsWith('/slow')) {
      const t = setTimeout(() => {
        pendingTimers.delete(t);
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, slow: true }));
        }
      }, 450);
      pendingTimers.add(t);
      req.on('close', () => {
        clearTimeout(t);
        pendingTimers.delete(t);
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, url: req.url }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const rssBeforeMb = process.memoryUsage().rss / (1024 * 1024);

    const fastCalls = Array.from({ length: 16 }, (_, idx) =>
      fetchWithTimeout(`${baseUrl}/fast?i=${idx}`, undefined, 3000).then(async (r) => {
        assert.equal(r.status, 200);
        return (await r.json()) as { ok: boolean; url: string };
      })
    );

    const abortedCalls = Array.from({ length: 16 }, (_, idx) =>
      fetchWithTimeout(`${baseUrl}/slow?i=${idx}`, undefined, 15 + (idx % 5) * 5).then(
        () => ({ aborted: false }),
        (err: unknown) => ({
          aborted: true,
          name: err instanceof Error ? err.name : String(err),
        })
      )
    );

    const [fastResults, abortedResults] = await Promise.all([
      Promise.all(fastCalls),
      Promise.all(abortedCalls),
    ]);

    assert.equal(fastResults.length, 16);
    for (const item of fastResults) {
      assert.equal(item.ok, true);
    }

    assert.equal(abortedResults.length, 16);
    for (const item of abortedResults) {
      assert.equal(item.aborted, true, 'Slow requests must abort cleanly at timeout');
    }

    // Node 22's bundled undici 6 keys pools by origin. Newer dispatchers
    // distinguish HTTP/1-only pools with a suffix. Check the actual requests too.
    assert.deepEqual([...versions], ['1.1']);
    const { dispatcher } = getActiveGlobalDispatcher();
    const options = readSymbolProp(dispatcher, 'options') as { allowH2?: boolean };
    assert.equal(options.allowH2, false);
    const clients = readSymbolProp(dispatcher, 'clients');
    if (clients instanceof Map) {
      const keys = Array.from(clients.keys()).map(String);
      const expected = process.versions.undici?.startsWith('6.') ? baseUrl : `${baseUrl}#http1-only`;
      assert.ok(
        keys.includes(expected),
        `Expected ${expected} pool key in undici Agent, got: ${keys.join(', ')}`
      );
    }

    const rssAfterMb = process.memoryUsage().rss / (1024 * 1024);
    assert.ok(
      rssAfterMb - rssBeforeMb < 150,
      `Expected bounded RSS growth during concurrent aborts, delta was ${(rssAfterMb - rssBeforeMb).toFixed(1)} MB`
    );
  } finally {
    for (const t of pendingTimers) clearTimeout(t);
    pendingTimers.clear();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
