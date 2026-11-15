import { describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:net';
import { isPortFree, PORT_WAIT_MS } from './local-process';

describe('isPortFree', () => {
  it('is false while something listens on the port, true once it is gone', async () => {
    const srv: Server = createServer();
    const port = await new Promise<number>((r) => srv.listen(0, '127.0.0.1', () => r((srv.address() as { port: number }).port)));
    expect(await isPortFree(port)).toBe(false);
    await new Promise<void>((r) => srv.close(() => r()));
    expect(await isPortFree(port)).toBe(true);
  });

  it('waits 15 min for a first-run download before giving up', () => {
    expect(PORT_WAIT_MS).toBe(15 * 60_000);
  });
});
