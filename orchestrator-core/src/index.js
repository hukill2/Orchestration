const http = require('http');
const { WebSocketServer } = require('ws');
const eventBus = require('./event-bus');
const { createApp } = require('./create-app');

function startServer(options = {}) {
  const { app } = createApp(options);
  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  const broadcast = (type, payload) => {
    wss.clients.forEach((client) => {
      if (client.readyState === client.OPEN) {
        client.send(JSON.stringify({ type, payload }));
      }
    });
  };

  const events = [
    'task.proposed',
    'task.transitioned',
    'task.approved',
    'task.executing',
    'task.completed',
    'task.failed',
    'task.rejected',
    'task.edited'
  ];

  events.forEach((event) => {
    eventBus.removeAllListeners(event);
    eventBus.on(event, (payload) => {
      broadcast(event, payload);
    });
  });

  eventBus.removeAllListeners('mode.changed');
  eventBus.on('mode.changed', (payload) => {
    broadcast('mode.changed', payload);
  });

  const envPort = Number(process.env.PORT);
  const port = options.port ?? (Number.isInteger(envPort) && envPort > 0 ? envPort : 4000);
  server.listen(port, () => {
    console.log('Orchestrator core listening on http://localhost:' + port);
  });

  return { app, server, wss };
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer, createApp };