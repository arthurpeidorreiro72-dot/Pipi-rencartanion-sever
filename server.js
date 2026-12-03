'use strict';
const http = require('http');
const { Server } = require('socket.io');
const { attach } = require('./rooms');

const PORT = process.env.PORT || 3000;
const httpServer = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end('Pipi server OK\n');            // útil para o "acordar" e para health-check
});
const io = new Server(httpServer, {
  cors: { origin: '*' },
  transports: ['websocket', 'polling'],
  pingInterval: 10000, pingTimeout: 10000,
  perMessageDeflate: false,               // menos CPU, menor latência
  maxHttpBufferSize: 1e5,
});
const { rooms } = attach(io);
setInterval(() => console.log(`salas: ${rooms.size}`), 60000).unref();
httpServer.listen(PORT, () => console.log('Pipi server na porta ' + PORT));
