import http from 'http';
import { createApp } from './app';
import { closeDbPool } from './config/database';
import { env } from './config/env';
import { attachSocketServer } from './realtime/socketServer';

if (!env.auth.jwtAccessSecret) {
  console.warn(
    '[Config Warning] JWT_ACCESS_SECRET is not configured. Authentication endpoints and Socket.IO connections will reject requests until set.'
  );
}

const app = createApp();
const server = http.createServer(app);
const io = attachSocketServer(server);

server.listen(env.port, () => {
  console.log(`DebugBridge API server running on http://localhost:${env.port} (${env.nodeEnv})`);
});

const shutdown = async (signal: string): Promise<void> => {
  console.log(`\nReceived ${signal}. Shutting down gracefully...`);
  io.close(() => {
    server.close(async () => {
      await closeDbPool();
      process.exit(0);
    });
  });
};

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});
