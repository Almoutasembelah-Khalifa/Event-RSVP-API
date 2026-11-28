import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { runOutboxTick } from '../src/email/outbox.js';
import { EmailSendError, type EmailMessage, type EmailSender } from '../src/email/sender.js';
import { cancelRsvp, createEvent, makeApp, registerUser, resetDb, rsvpTo } from './helpers.js';

const { app, db } = makeApp();
beforeEach(() => resetDb(db));
afterAll(() => db.destroy());

const MIN = 60_000;
const fail = (status: number) =>
  new EmailSendError(`provider said ${status}`, {
    status,
    retryable: status === 429 || status >= 500,
  });
const timeout = () =>
  new EmailSendError('The operation was aborted due to timeout', {
    retryable: true,
    cause: new DOMException('timed out', 'TimeoutError'),
  });

// Plays back one outcome per call; 'ok' (or an empty script) succeeds.
function fakeSender(script: Array<'ok' | Error> = [], { always }: { always?: Error } = {}) {
  const calls: EmailMessage[] = [];
  const sender: EmailSender = {
    async send(msg) {
      calls.push(msg);
      const next = always ?? script.shift() ?? 'ok';
      if (next !== 'ok') throw next;
      return { providerId: 'fake-id' };
    },
  };
  return { sender, calls };
}

// CUJ 3 setup: A holds the only seat, B waits, A cancels, so B is promoted and emailed.
async function promoteB() {
  const { token: organizer } = await registerUser(app);
  const a = await registerUser(app);
  const b = await registerUser(app);
  const event = await createEvent(app, organizer, { capacity: 1, title: 'Launch party' });
  await rsvpTo(app, a.token, event.id);
  await rsvpTo(app, b.token, event.id);
  await cancelRsvp(app, a.token, event.id);
  const row = await db
    .selectFrom('email_outbox')
    .innerJoin('rsvps', 'rsvps.id', 'email_outbox.rsvp_id')
    .selectAll('email_outbox')
    .where('rsvps.event_id', '=', event.id)
    .executeTakeFirstOrThrow();
  return { b, event, row };
}

const getRow = (id: string) =>
  db.selectFrom('email_outbox').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

// A little ahead of the DB clock, so the new row's next_attempt_at = now() is due.
const soon = () => new Date(Date.now() + 1000);

describe('G3: email outbox', () => {
  it('a promotion queues one pending email in the same transaction', async () => {
    const { b, row } = await promoteB();
    expect(row).toMatchObject({
      to_email: b.user.email,
      subject: "You're in: Launch party",
      status: 'pending',
      attempts: 0,
    });
    expect(row.body).toContain('(UTC)');
  });

  it('a successful send marks the row sent, using the row id as idempotency key', async () => {
    const { row } = await promoteB();
    const { sender, calls } = fakeSender(['ok']);
    const now = soon();

    expect(await runOutboxTick(db, sender, now)).toEqual({ sent: 1, retried: 0, failed: 0 });
    expect(calls).toEqual([
      { to: row.to_email, subject: row.subject, text: row.body, idempotencyKey: row.id },
    ]);
    expect(await getRow(row.id)).toMatchObject({ status: 'sent', attempts: 1, sent_at: now });
    // Nothing left to send.
    expect(await runOutboxTick(db, sender, now)).toEqual({ sent: 0, retried: 0, failed: 0 });
  });

  it('503 three times: retried after 1 min, then 5 min, then marked failed', async () => {
    const { row } = await promoteB();
    const { sender } = fakeSender([fail(503), fail(503), fail(503)]);

    const t1 = soon();
    expect(await runOutboxTick(db, sender, t1)).toMatchObject({ retried: 1 });
    expect(await getRow(row.id)).toMatchObject({
      status: 'pending',
      attempts: 1,
      next_attempt_at: new Date(t1.getTime() + MIN),
    });
    expect((await getRow(row.id)).last_error).toMatch(/^503: /);

    // Not due yet: nothing happens.
    expect(await runOutboxTick(db, sender, t1)).toEqual({ sent: 0, retried: 0, failed: 0 });

    const t2 = new Date(t1.getTime() + MIN);
    await runOutboxTick(db, sender, t2);
    expect(await getRow(row.id)).toMatchObject({
      status: 'pending',
      attempts: 2,
      next_attempt_at: new Date(t2.getTime() + 5 * MIN),
    });

    const t3 = new Date(t2.getTime() + 5 * MIN);
    expect(await runOutboxTick(db, sender, t3)).toMatchObject({ failed: 1 });
    expect(await getRow(row.id)).toMatchObject({ status: 'failed', attempts: 3, sent_at: null });
  });

  it('a 400 marks the row failed after one attempt', async () => {
    const { row } = await promoteB();
    const { sender } = fakeSender([fail(400)]);
    expect(await runOutboxTick(db, sender, soon())).toMatchObject({ failed: 1 });
    expect(await getRow(row.id)).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('a timeout is retried and recorded as "timeout"', async () => {
    const { row } = await promoteB();
    const { sender } = fakeSender([timeout()]);
    expect(await runOutboxTick(db, sender, soon())).toMatchObject({ retried: 1 });
    const after = await getRow(row.id);
    expect(after).toMatchObject({ status: 'pending', attempts: 1 });
    expect(after.last_error).toMatch(/^timeout: /);
  });

  it('a NUL in the provider error does not roll back the rest of the tick', async () => {
    const first = await promoteB();
    const second = await promoteB();
    const bad = new EmailSendError('bad\u0000body', { status: 422, retryable: false });
    const { sender, calls } = fakeSender(['ok', bad]);

    expect(await runOutboxTick(db, sender, soon())).toEqual({ sent: 1, retried: 0, failed: 1 });
    expect(await getRow(first.row.id)).toMatchObject({ status: 'sent', attempts: 1 });
    expect(await getRow(second.row.id)).toMatchObject({
      status: 'failed',
      attempts: 1,
      last_error: '422: badbody',
    });
    // Nothing is re-sent on the next tick.
    await runOutboxTick(db, sender, soon());
    expect(calls).toHaveLength(2);
  });

  it('skips the email if the promoted attendee cancelled before it was sent', async () => {
    const { b, event, row } = await promoteB();
    await cancelRsvp(app, b.token, event.id);
    const { sender, calls } = fakeSender();

    expect(await runOutboxTick(db, sender, soon())).toEqual({ sent: 0, retried: 0, failed: 1 });
    expect(calls).toHaveLength(0);
    expect(await getRow(row.id)).toMatchObject({
      status: 'failed',
      attempts: 0,
      last_error: 'skipped: RSVP is no longer confirmed',
    });
  });

  it('CUJ 5: a provider that always fails never undoes the promotion', async () => {
    const { b, event, row } = await promoteB();
    const { sender } = fakeSender([], { always: fail(503) });
    let now = soon();
    for (let i = 0; i < 3; i++) {
      await runOutboxTick(db, sender, now);
      now = new Date(now.getTime() + 10 * MIN);
    }
    expect(await getRow(row.id)).toMatchObject({ status: 'failed', attempts: 3 });
    const rsvp = await db
      .selectFrom('rsvps')
      .select('status')
      .where('event_id', '=', event.id)
      .where('user_id', '=', b.user.id)
      .executeTakeFirstOrThrow();
    expect(rsvp.status).toBe('confirmed');
  });
});
