'use strict';
// Starts the engine: API, live events, backup scheduler. Used by the desktop app and by `npm run engine`.
const { createServer } = require('./api');
const schedule = require('./schedule');
const servers = require('./servers');
const { runTask } = require('./events');
const { DIRS } = require('./util');

function startEngine({ port = Number(process.env.SERIN_PORT) || 0, host = '127.0.0.1', token = process.env.SERIN_TOKEN || '1' } = {}) {
  return new Promise((resolve, reject) => {
    let actualPort = port;
    const ok = new Set();
    const server = createServer({ allowedHosts: (h) => ok.has(h), token });
    server.on('error', reject);
    server.listen(port, host, () => {
      actualPort = server.address().port;
      ok.add(`127.0.0.1:${actualPort}`);
      ok.add(`localhost:${actualPort}`);
      schedule.start(runTask);
  require('./trash').start();
  require('./sleep').start();
  require('./playit').start();
      resolve({ token, port: actualPort, url: `http://127.0.0.1:${actualPort}/`, close: () => server.close(), stopAll: async () => { await servers.stopAll(); require('./playit').stopAgent(); }, dataDir: DIRS.data });
    });
  });
}

module.exports = { startEngine };

if (require.main === module) {
  startEngine({ port: Number(process.env.SERIN_PORT) || 8765 }).then((e) => {
    console.log(`Serin engine running at ${e.url}`);
    console.log(`Data folder: ${e.dataDir}`);
    const shutdown = async () => { console.log('Stopping servers...'); await e.stopAll(); process.exit(0); };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  });
}
