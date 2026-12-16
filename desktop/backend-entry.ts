import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';

export interface DesktopServerHandle {
  port: number;
  url: string;
  close: () => Promise<void>;
}

export async function startDesktopServer(distDir: string): Promise<DesktopServerHandle> {
  process.env.NETWATCH_ALLOW_PRIVATE_LAN = 'true';

  const app = await createApp({ distDir, staticOnly: true });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
    srv.once('error', reject);
  });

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
