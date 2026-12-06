import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import {
  SIGNALING_HEARTBEAT_INTERVAL_MS,
  SIGNALING_MAX_PAYLOAD_BYTES,
  SignalingRoomManager,
  attachSignalingToWss,
} from './signaling';

const PORT = Number(process.env.PORT) || 8787;
const DIST_DIR = resolve(process.cwd(), 'dist');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

function createHttpHandler(getRoomCount: () => number) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const rawUrl = req.url ?? '/';
    const pathname = rawUrl.split('?')[0];

    // Health check endpoint (used by Render & wake-up probes)
    if (pathname === '/health') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      });
      res.end(
        JSON.stringify({
          status: 'ok',
          mode: 'webrtc-signaling',
          rooms: getRoomCount(),
        })
      );
      return;
    }

    // Serve built static frontend from dist/ when present (all-in-one deploy mode)
    if (existsSync(DIST_DIR)) {
      const cleanRel = normalize(
        pathname === '/' ? '/index.html' : pathname
      ).replace(/^(\.\.(\/|\\|$))+/, '');
      let filePath = join(DIST_DIR, cleanRel);

      if (!filePath.startsWith(DIST_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        // SPA fallback to dist/index.html for invite links like /?room=<token>
        filePath = join(DIST_DIR, 'index.html');
      }

      if (existsSync(filePath)) {
        const ext = extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
        const isImmutableAsset = pathname.startsWith('/assets/');
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': isImmutableAsset
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        });
        res.end(readFileSync(filePath));
        return;
      }
    }

    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end(
      'Glicesando WebRTC Signaling Server is running. Connect via /ws or check /health.'
    );
  };
}

export interface StartedSignalingServer {
  wss: WebSocketServer;
  manager: SignalingRoomManager;
  port: number;
  close: () => Promise<void>;
}

export function startServer(port = PORT): StartedSignalingServer {
  let roomCountFn = () => 0;
  const httpServer = createServer((req, res) =>
    createHttpHandler(roomCountFn)(req, res)
  );

  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: SIGNALING_MAX_PAYLOAD_BYTES,
  });

  const { manager, dispose } = attachSignalingToWss(wss, {
    heartbeatIntervalMs: SIGNALING_HEARTBEAT_INTERVAL_MS,
  });
  roomCountFn = () => manager.getRoomCount();

  wss.on('close', () => {
    dispose();
  });

  httpServer.listen(port, '0.0.0.0', () => {
    const addr = httpServer.address();
    const actualPort =
      typeof addr === 'object' && addr ? addr.port : port;
    console.log(
      `[glicesando-signal] Server listening on http://0.0.0.0:${actualPort} (WS at /ws, health at /health)`
    );
  });

  return {
    wss,
    manager,
    port,
    close: () =>
      new Promise<void>((resolveClose) => {
        dispose();
        for (const client of wss.clients) {
          client.terminate();
        }
        wss.close(() => {
          httpServer.close(() => resolveClose());
        });
      }),
  };
}

// Start directly when executed via `npm run server` or `npm start`
const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] !== undefined &&
  process.argv[1].endsWith('index.ts');

if (isMain) {
  startServer();
}
