import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';

export interface DesktopServerHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

export const DESKTOP_PREFERRED_PORTS = [17845, 17846, 17847, 17848, 0] as const;

async function listenOnFirstAvailablePort(
  app: Awaited<ReturnType<typeof createApp>>,
  ports: readonly number[]
): Promise<ReturnType<typeof app.listen>> {
  let lastError: unknown = null;
  for (const candidatePort of ports) {
    try {
      const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
        const srv = app.listen(candidatePort, '127.0.0.1', () => {
          srv.removeListener('error', reject);
          resolve(srv);
        });
        srv.once('error', reject);
      });
      return server;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Failed to bind local Mossad Net desktop server port.');
}

export async function startDesktopServer(distDir: string): Promise<DesktopServerHandle> {
  process.env.NETWATCH_ALLOW_PRIVATE_LAN = 'true';

  const app = await createApp({ distDir, staticOnly: true });
  const server = await listenOnFirstAvailablePort(app, DESKTOP_PREFERRED_PORTS);

  const addr = server.address() as AddressInfo | null;
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind local Mossad Net desktop server port.');
  }

  return {
    port: addr.port,
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
