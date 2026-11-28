import type { Kysely, Transaction } from 'kysely';
import type { Database } from '../db/types.js';
import { EmailSendError, type EmailSender } from './sender.js';

export interface PromotionEmail {
  rsvpId: string;
  toEmail: string;
  name: string;
  eventTitle: string;
  startsAt: Date;
}

const BATCH_SIZE = 10;
const MAX_ATTEMPTS = 3;
const BACKOFF_MS = [60_000, 5 * 60_000]; // after attempt 1, after attempt 2

// Runs inside the promotion transaction, so the promotion and its email exist together or not at all.
export async function enqueuePromotionEmail(tx: Transaction<Database>, email: PromotionEmail) {
  await tx
    .insertInto('email_outbox')
    .values({
      rsvp_id: email.rsvpId,
      to_email: email.toEmail,
      subject: `You're in: ${email.eventTitle}`,
      body: [
        `Hi ${email.name},`,
        '',
        `A seat opened up, and your RSVP for "${email.eventTitle}" is now confirmed.`,
        `It starts at ${email.startsAt.toISOString()} (UTC).`,
      ].join('\n'),
    })
    .execute();
}

function errorLabel(err: EmailSendError) {
  if (err.status) return String(err.status);
  const name = (err.cause as { name?: string } | undefined)?.name;
  return name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'network';
}

// `now` is used everywhere instead of SQL now(), so tests can move time forward.
// shortcut: holds the transaction open during up to 10 sends of 5s each; add a `sending` status if this ever runs at scale.
export async function runOutboxTick(db: Kysely<Database>, sender: EmailSender, now = new Date()) {
  return db.transaction().execute(async (tx) => {
    const rows = await tx
      .selectFrom('email_outbox')
      .innerJoin('rsvps', 'rsvps.id', 'email_outbox.rsvp_id')
      .selectAll('email_outbox')
      .select('rsvps.status as rsvp_status')
      .where('email_outbox.status', '=', 'pending')
      .where('email_outbox.next_attempt_at', '<=', now)
      .orderBy('email_outbox.created_at')
      .orderBy('email_outbox.id')
      .limit(BATCH_SIZE)
      // Lock only outbox rows: locking the RSVP would block cancels during the sends.
      .forUpdate('email_outbox')
      .skipLocked()
      .execute();

    const result = { sent: 0, retried: 0, failed: 0 };
    for (const row of rows) {
      // Don't tell someone they're in after they cancelled.
      if (row.rsvp_status !== 'confirmed') {
        await tx
          .updateTable('email_outbox')
          .set({ status: 'failed', last_error: 'skipped: RSVP is no longer confirmed' })
          .where('id', '=', row.id)
          .execute();
        result.failed++;
        continue;
      }

      const attempts = row.attempts + 1;
      try {
        await sender.send({
          to: row.to_email,
          subject: row.subject,
          text: row.body,
          idempotencyKey: row.id,
        });
        await tx
          .updateTable('email_outbox')
          .set({ status: 'sent', attempts, sent_at: now, last_error: null })
          .where('id', '=', row.id)
          .execute();
        result.sent++;
      } catch (caught) {
        const err =
          caught instanceof EmailSendError
            ? caught
            : new EmailSendError(String(caught), { retryable: true, cause: caught });
        const failed = !err.retryable || attempts >= MAX_ATTEMPTS;
        await tx
          .updateTable('email_outbox')
          .set({
            attempts,
            // NUL from a provider body would make PostgreSQL reject the update and roll back the tick.
            last_error: `${errorLabel(err)}: ${err.message.replaceAll('\u0000', '').slice(0, 500)}`,
            status: failed ? 'failed' : 'pending',
            ...(failed
              ? {}
              : { next_attempt_at: new Date(now.getTime() + BACKOFF_MS[attempts - 1]) }),
          })
          .where('id', '=', row.id)
          .execute();
        if (failed) result.failed++;
        else result.retried++;
      }
    }
    return result;
  });
}

export function startOutboxWorker(db: Kysely<Database>, sender: EmailSender, intervalMs: number) {
  let current: Promise<void> | undefined;
  const tick = async () => {
    try {
      const r = await runOutboxTick(db, sender);
      if (r.sent + r.retried + r.failed > 0) console.log(JSON.stringify({ outbox: r }));
    } catch (err) {
      console.error('Outbox tick failed:', err); // keep the timer alive
    } finally {
      current = undefined;
    }
  };
  const timer = setInterval(() => {
    current ??= tick(); // skip this tick if the last one is still running
  }, intervalMs);

  return async function stop() {
    clearInterval(timer);
    await current;
  };
}
