/**
 * SafetyGuard's network gate for a single real placement: `armOnePlacement()` only has effect under
 * `QB_ALLOW_PLACEMENT=1` (the feature flag in src/app/system.ts), lets exactly one `placeWidget` through,
 * and never touches cashout/cancel/placeToto/WidgetBetOperations, which stay blocked regardless.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SafetyGuard } from '../../src/browser/safety.js';
import { silentLogger } from '../../src/observability/logger.js';

type RouteHandler = (route: ReturnType<typeof fakeRoute>) => Promise<void>;

function fakeRoute(url: string, method = 'POST') {
  const calls: string[] = [];
  return {
    request: () => ({ url: () => url, method: () => method }),
    continue: async () => { calls.push('continue'); },
    abort: async () => { calls.push('abort'); },
    calls,
  };
}

async function installHandler(guard: SafetyGuard): Promise<(url: string, method?: string) => Promise<string[]>> {
  let handler: RouteHandler | undefined;
  const context = { route: (_m: unknown, h: RouteHandler) => { handler = h; } } as unknown as Parameters<SafetyGuard['install']>[0];
  await guard.install(context);
  return async (url: string, method = 'POST') => {
    const r = fakeRoute(url, method);
    await handler!(r);
    return r.calls;
  };
}

const PLACE = 'https://sb2betgateway.biahosted.com/api/widget/placeWidget';
const TOTO = 'https://sb2betgateway.biahosted.com/api/widget/placeToto';
const CASHOUT = 'https://sb2betgateway.biahosted.com/api/WidgetBetOperations/cashout';

describe('SafetyGuard — one approved placeWidget', () => {
  afterEach(() => { delete process.env.QB_ALLOW_PLACEMENT; });

  it('blocks placeWidget by default, even after armOnePlacement(), without QB_ALLOW_PLACEMENT=1', async () => {
    const guard = new SafetyGuard(true, silentLogger);
    guard.armOnePlacement(); // no-op: the env var gate is not set
    const call = await installHandler(guard);
    expect(await call(PLACE)).toEqual(['abort']);
    expect(guard.blocked).toBe(1);
  });

  it('QB_ALLOW_PLACEMENT=1 + armOnePlacement lets exactly ONE placeWidget through, then blocks again', async () => {
    process.env.QB_ALLOW_PLACEMENT = '1';
    const guard = new SafetyGuard(true, silentLogger);
    const call = await installHandler(guard);
    expect(await call(PLACE)).toEqual(['abort']); // not armed yet
    guard.armOnePlacement();
    expect(await call(PLACE)).toEqual(['continue']); // the one click the user approved
    expect(await call(PLACE)).toEqual(['abort']); // consumed: the next one is blocked again
  });

  it('placeToto / WidgetBetOperations (cashout, cancel…) stay blocked even while armed', async () => {
    process.env.QB_ALLOW_PLACEMENT = '1';
    const guard = new SafetyGuard(true, silentLogger);
    guard.armOnePlacement();
    const call = await installHandler(guard);
    expect(await call(TOTO)).toEqual(['abort']);
    expect(await call(CASHOUT)).toEqual(['abort']);
    // the arm is still live for the right endpoint afterwards: these never consumed it
    expect(await call(PLACE)).toEqual(['continue']);
  });
});
