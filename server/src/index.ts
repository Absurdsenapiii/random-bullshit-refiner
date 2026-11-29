// RBR server entry point.

import { loadConfig, APP_VERSION, looksCloudSynced } from './config.ts';
import { buildApp } from './app.ts';

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    console.error(`RBR configuration error: ${(e as Error).message}`);
    process.exit(1);
  }
  const { app, store } = await buildApp(config);
  store.applyRetention();
  const retention = setInterval(() => store.applyRetention(), 60 * 60_000);
  retention.unref();

  try {
    await app.listen({ host: config.host, port: config.port });
  } catch (e) {
    const code = (e as { code?: string }).code;
    console.error(code === 'EADDRINUSE' ? `RBR could not start: port ${config.port} is already in use. Set RBR_PORT to another port.` : `RBR could not start: ${(e as Error).message}`);
    process.exit(1);
  }

  const shown = config.host.includes(':') ? `[${config.host}]` : config.host;
  console.log(`\n  Random Bullshit Refiner ${APP_VERSION}`);
  console.log(`  Open http://${shown === '0.0.0.0' ? '127.0.0.1' : shown}:${config.port}`);
  if (config.loopbackOnly) console.log('  Listening on this machine only.');
  else if (config.accessToken) console.log('  Listening beyond this machine: access token required. Use HTTPS (see SECURITY.md).');
  else console.log('  Container mode without an access token: publish the port to 127.0.0.1 only (see docker-compose.yml).');
  console.log('  No telemetry. Applicant data stays in memory unless you save a project.');
  if (looksCloudSynced(config.dataDir)) console.log('  Warning: the data directory looks like a cloud-synced folder. Set RBR_DATA_DIR to a local folder.');
  console.log('  Press Ctrl+C to stop.\n');

  const shutdown = async () => {
    clearInterval(retention);
    await app.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
