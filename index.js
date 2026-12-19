import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import http from 'http';
import express from 'express';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(here, '..', '.env') });

const { ensureSeeded } = await import('./db.js');
const { createApp } = await import('./app.js');
ensureSeeded();

const server = http.createServer();
const io = new Server(server, { cors: { origin: '*' } });
const app = createApp(io);
server.on('request', app);

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const DEMO_KEY = process.env.DEMO_KEY || 'golden-demo';
io.use((socket, next) => {
  const { token, demoKey } = socket.handshake.auth || {};
  if (demoKey && process.env.DEMO_MODE !== 'false' && demoKey === DEMO_KEY) { socket.data.role = 'demo'; return next(); }
  try { socket.data.role = jwt.verify(token, SECRET).role; next(); } catch { next(new Error('unauthorized')); }
});
const presence = () => io.emit('presence', { victim: (io.sockets.adapter.rooms.get('victim') || new Set()).size });
io.on('connection', (socket) => {
  socket.join(socket.data.role);
  presence();
  socket.on('disconnect', () => setTimeout(presence, 50));
});

// serve the built client when running `npm start`
const dist = path.join(here, '..', 'client', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^\/(?!api|socket\.io).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
}

const PORT = Number(process.env.PORT) || 4000;
server.listen(PORT, () => console.log(`Golden-Hour API + sockets listening on http://localhost:${PORT}`));
