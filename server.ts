import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import {
  generateUniqueCode,
  isValidRoomCode,
  parseClientMessage,
  type ServerMessage,
} from './src/lib/castProtocol.ts';

interface Room {
  code: string;
  tv: WebSocket;
  sender: WebSocket | null;
}

interface ClientMeta {
  tvCode: string | null;
  joinedCode: string | null;
  isAlive: boolean;
}

const PORT = Number(process.env.PORT) || 3000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isProd = process.env.NODE_ENV === 'production';

const rooms = new Map<string, Room>();
const clientMeta = new WeakMap<WebSocket, ClientMeta>();

function send(ws: WebSocket, message: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function cleanupSenderFromRoom(ws: WebSocket, code: string | null): void {
  if (!code) return;
  const room = rooms.get(code);
  if (room && room.sender === ws) {
    room.sender = null;
    send(room.tv, { type: 'sender-left' });
  }
}

function cleanupTvRoom(ws: WebSocket, code: string | null): void {
  if (!code) return;
  const room = rooms.get(code);
  if (room && room.tv === ws) {
    if (room.sender) {
      const senderMeta = clientMeta.get(room.sender);
      if (senderMeta) {
        senderMeta.joinedCode = null;
      }
      send(room.sender, { type: 'tv-disconnected' });
    }
    rooms.delete(code);
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, activeRooms: rooms.size });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    clientMeta.set(ws, {
      tvCode: null,
      joinedCode: null,
      isAlive: true,
    });

    ws.on('pong', () => {
      const meta = clientMeta.get(ws);
      if (meta) meta.isAlive = true;
    });

    ws.on('message', (data) => {
      const meta = clientMeta.get(ws);
      if (!meta) return;

      const msg = parseClientMessage(data.toString());
      if (!msg) {
        send(ws, {
          type: 'error',
          reason: 'bad-request',
          message: 'Mensaje no válido.',
        });
        return;
      }

      switch (msg.type) {
        case 'ping': {
          meta.isAlive = true;
          send(ws, { type: 'pong' });
          break;
        }
        case 'register-tv': {
          if (meta.tvCode && rooms.has(meta.tvCode)) {
            send(ws, { type: 'tv-registered', code: meta.tvCode });
            break;
          }
          const existing = new Set(rooms.keys());
          const code = generateUniqueCode(existing);
          rooms.set(code, { code, tv: ws, sender: null });
          meta.tvCode = code;
          send(ws, { type: 'tv-registered', code });
          break;
        }
        case 'check-code': {
          const room = isValidRoomCode(msg.code) ? rooms.get(msg.code) : undefined;
          send(ws, {
            type: 'code-status',
            code: msg.code,
            valid: Boolean(room && room.tv !== ws && room.sender === null),
          });
          break;
        }
        case 'join-room': {
          if (!isValidRoomCode(msg.code)) {
            send(ws, {
              type: 'error',
              reason: 'invalid-code',
              message: 'Introduce un código de 6 dígitos.',
            });
            break;
          }
          const room = rooms.get(msg.code);
          if (!room || room.tv === ws) {
            send(ws, {
              type: 'error',
              reason: 'invalid-code',
              message: 'Código no encontrado. Comprueba el código de tu tele.',
            });
            break;
          }
          if (room.sender !== null && room.sender !== ws) {
            send(ws, {
              type: 'error',
              reason: 'room-busy',
              message: 'Esta tele ya está recibiendo una pantalla.',
            });
            break;
          }
          if (meta.joinedCode && meta.joinedCode !== msg.code) {
            cleanupSenderFromRoom(ws, meta.joinedCode);
          }
          room.sender = ws;
          meta.joinedCode = msg.code;
          send(ws, { type: 'joined-room', code: msg.code });
          send(room.tv, { type: 'sender-joined' });
          break;
        }
        case 'leave-room': {
          if (meta.joinedCode === msg.code) {
            cleanupSenderFromRoom(ws, msg.code);
            meta.joinedCode = null;
          }
          break;
        }
        case 'signal': {
          const room = rooms.get(msg.code);
          if (!room) break;
          if (ws === room.sender) {
            send(room.tv, {
              type: 'signal',
              code: msg.code,
              payload: msg.payload,
            });
          } else if (ws === room.tv && room.sender) {
            send(room.sender, {
              type: 'signal',
              code: msg.code,
              payload: msg.payload,
            });
          }
          break;
        }
      }
    });

    ws.on('close', () => {
      const meta = clientMeta.get(ws);
      if (!meta) return;
      cleanupSenderFromRoom(ws, meta.joinedCode);
      cleanupTvRoom(ws, meta.tvCode);
    });
  });

  const heartbeat = setInterval(() => {
    for (const client of wss.clients) {
      const meta = clientMeta.get(client);
      if (!meta) continue;
      if (!meta.isAlive) {
        client.terminate();
        continue;
      }
      meta.isAlive = false;
      client.ping();
    }
  }, 25_000);

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  if (isProd) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`ScreenCast TV server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
