import { sql, type Transaction } from 'kysely';
import type { Database, Event } from '../db/types.js';
import { enqueuePromotionEmail } from '../email/outbox.js';
import { conflict, notFound } from '../errors.js';

// Every write that changes who holds a seat runs inside one transaction that starts here.
// Always use `tx` inside it, never `db`: a second connection would get around the lock.
export async function lockEvent(tx: Transaction<Database>, eventId: string): Promise<Event> {
  const event = await tx
    .selectFrom('events')
    .selectAll()
    .where('id', '=', eventId)
    .forUpdate()
    .executeTakeFirst();
  if (!event) throw notFound('EVENT_NOT_FOUND', 'Event not found.');
  return event;
}

export function assertNotStarted(event: Event) {
  if (event.starts_at <= new Date()) {
    throw conflict('EVENT_STARTED', 'This event has already started.');
  }
}

export async function countConfirmed(tx: Transaction<Database>, eventId: string) {
  const { n } = await tx
    .selectFrom('rsvps')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('event_id', '=', eventId)
    .where('status', '=', 'confirmed')
    .executeTakeFirstOrThrow();
  return n;
}

// The only place a waitlisted RSVP becomes confirmed. Oldest in line first.
export async function promote(tx: Transaction<Database>, event: Event, n: number) {
  if (n <= 0) return [];
  const next = await tx
    .selectFrom('rsvps')
    .innerJoin('users', 'users.id', 'rsvps.user_id')
    .select(['rsvps.id', 'users.email', 'users.name'])
    .where('rsvps.event_id', '=', event.id)
    .where('rsvps.status', '=', 'waitlisted')
    .orderBy('rsvps.queued_at')
    .orderBy('rsvps.id')
    .limit(n)
    .execute();
  if (next.length === 0) return [];

  const ids = next.map((r) => r.id);
  await tx
    .updateTable('rsvps')
    .set({ status: 'confirmed', confirmed_at: sql`clock_timestamp()` })
    .where('id', 'in', ids)
    .execute();
  for (const r of next) {
    await enqueuePromotionEmail(tx, {
      rsvpId: r.id,
      toEmail: r.email,
      name: r.name,
      eventTitle: event.title,
      startsAt: event.starts_at,
    });
  }
  return ids;
}
