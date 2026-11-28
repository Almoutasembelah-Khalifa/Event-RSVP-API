import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { notFound } from '../errors.js';
import type { z } from '../zod.js';
import type { ListRsvpsQuery, PageQuery, RsvpWithPosition } from './schemas.js';
import { assertNotStarted, countConfirmed, lockEvent, promote } from './seats.js';

// 1 + waitlisted RSVPs ahead in line. Compared in SQL, so queued_at keeps its microseconds.
const waitlistPosition = sql<number | null>`case when rsvps.status = 'waitlisted' then (
  select count(*)::int + 1 from rsvps w
  where w.event_id = rsvps.event_id and w.status = 'waitlisted'
    and (w.queued_at, w.id) < (rsvps.queued_at, rsvps.id)
) end`.as('waitlist_position');

function getRsvp(dbOrTx: Kysely<Database>, id: string): Promise<RsvpWithPosition> {
  return dbOrTx
    .selectFrom('rsvps')
    .selectAll()
    .select(waitlistPosition)
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
}

export function rsvp(db: Kysely<Database>, eventId: string, userId: string) {
  return db.transaction().execute(async (tx) => {
    const event = await lockEvent(tx, eventId);
    assertNotStarted(event);

    const existing = await tx
      .selectFrom('rsvps')
      .select(['id', 'status'])
      .where('event_id', '=', eventId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (existing && existing.status !== 'cancelled') {
      return { rsvp: await getRsvp(tx, existing.id), created: false }; // G7: idempotent
    }

    const status =
      (await countConfirmed(tx, eventId)) < event.capacity ? 'confirmed' : 'waitlisted';
    // clock_timestamp(), not now(): the place in line is the order the lock was won.
    const values = {
      status,
      queued_at: sql<Date>`clock_timestamp()`,
      confirmed_at: status === 'confirmed' ? sql<Date>`clock_timestamp()` : null,
      cancelled_at: null,
    } as const;
    const { id } = existing
      ? await tx
          .updateTable('rsvps')
          .set(values)
          .where('id', '=', existing.id)
          .returning('id')
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto('rsvps')
          .values({ event_id: eventId, user_id: userId, ...values })
          .returning('id')
          .executeTakeFirstOrThrow();
    return { rsvp: await getRsvp(tx, id), created: true };
  });
}

export function cancel(db: Kysely<Database>, eventId: string, userId: string) {
  return db.transaction().execute(async (tx) => {
    const event = await lockEvent(tx, eventId);
    assertNotStarted(event);

    const current = await tx
      .selectFrom('rsvps')
      .select(['id', 'status'])
      .where('event_id', '=', eventId)
      .where('user_id', '=', userId)
      .where('status', '!=', 'cancelled')
      .executeTakeFirst();
    if (!current) throw notFound('RSVP_NOT_FOUND', 'You have no active RSVP for this event.');

    await tx
      .updateTable('rsvps')
      .set({ status: 'cancelled', cancelled_at: sql<Date>`clock_timestamp()` })
      .where('id', '=', current.id)
      .execute();
    if (current.status === 'confirmed') await promote(tx, event, 1);
    return getRsvp(tx, current.id);
  });
}

export async function listForEvent(
  db: Kysely<Database>,
  eventId: string,
  q: z.infer<typeof ListRsvpsQuery>,
) {
  let base = db.selectFrom('rsvps').where('rsvps.event_id', '=', eventId);
  if (q.status) base = base.where('rsvps.status', '=', q.status);
  const [rows, { total }] = await Promise.all([
    base
      .innerJoin('users', 'users.id', 'rsvps.user_id')
      .selectAll('rsvps')
      .select([waitlistPosition, 'users.name as user_name'])
      .orderBy('rsvps.queued_at')
      .orderBy('rsvps.id')
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize)
      .execute(),
    base.select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow(),
  ]);
  return { rows, total };
}

export async function listMine(db: Kysely<Database>, userId: string, q: z.infer<typeof PageQuery>) {
  const base = db
    .selectFrom('rsvps')
    .where('rsvps.user_id', '=', userId)
    .where('rsvps.status', 'in', ['confirmed', 'waitlisted']);
  const [rows, { total }] = await Promise.all([
    base
      .innerJoin('events', 'events.id', 'rsvps.event_id')
      .selectAll('rsvps')
      .select([
        waitlistPosition,
        'events.title as event_title',
        'events.starts_at as event_starts_at',
      ])
      .orderBy('events.starts_at')
      .orderBy('rsvps.id')
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize)
      .execute(),
    base.select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow(),
  ]);
  return { rows, total };
}
