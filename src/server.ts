import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/index.js';

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const app = createApp({ db, jwtSecret: config.JWT_SECRET });

const server = app.listen(config.PORT, () => console.log(`Listening on port ${config.PORT}`));

function shutdown() {
  server.close(async () => {
    await db.destroy();
    process.exit(0);
  });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
