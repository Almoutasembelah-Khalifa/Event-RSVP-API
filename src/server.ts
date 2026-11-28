import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createDb } from './db/index.js';
import { consoleSender } from './email/consoleSender.js';
import { startOutboxWorker } from './email/outbox.js';
import { createResendSender } from './email/resendSender.js';

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const app = createApp({ db, jwtSecret: config.JWT_SECRET });

const sender = config.EMAIL_API_KEY
  ? createResendSender({ apiKey: config.EMAIL_API_KEY, from: config.EMAIL_FROM! })
  : consoleSender;
console.log(config.EMAIL_API_KEY ? 'Email: Resend' : 'Email: console (EMAIL_API_KEY not set)');

const server = app.listen(config.PORT, () => console.log(`Listening on port ${config.PORT}`));
const stopWorker = startOutboxWorker(db, sender, config.OUTBOX_POLL_MS);

function shutdown() {
  server.close(async () => {
    await stopWorker();
    await db.destroy();
    process.exit(0);
  });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
