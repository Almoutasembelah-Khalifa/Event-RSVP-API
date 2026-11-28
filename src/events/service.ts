import { sql, type Kysely } from 'kysely';
import type { Database } from '../db/types.js';
import { conflict, forbidden, notFound, validationError, type ErrorDetail } from '../errors.js';
import { assertNotStarted, countConfirmed, lockEvent, promote } from '../rsvps/seats.js';
import type { z } from '../zod.js';
import type { CreateEventBody, ListEventsQuery, UpdateEventBody } from './schemas.js';

export function create(
  db: Kysely<Database>,
  organizerId: string,
  body: z.infer<typeof CreateEventBody>,
) {
  return db
    .insertInto('events')
    .values({
      organizer_id: organizerId,
      title: body.title,
      description: body.description ?? null,
      location: body.location ?? null,
      starts_at: body.startsAt,
      ends_at: body.endsAt,
      capacity: body.capacity,
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

export async function getById(db: Kysely<Database>, id: string) {
  const event = await db.selectFrom('events').selectAll().where('id', '=', id).executeTakeFirst();
  if (!event) throw notFound('EVENT_NOT_FOUND', 'Event not found.');
  return event;
}

export async function list(db: Kysely<Database>, q: z.infer<typeof ListEventsQuery>) {
  let base = db.selectFrom('events');
  if (q.from) base = base.where('starts_at', '>=', new Date(q.from));
  if (q.to) base = base.where('starts_at', '<', new Date(q.to));

  const [rows, { total }] = await Promise.all([
    base
      .selectAll()
      .orderBy('starts_at')
      .orderBy('id')
      .limit(q.pageSize)
      .offset((q.page - 1) * q.pageSize)
      .execute(),
    base.select(sql<number>`count(*)::int`.as('total')).executeTakeFirstOrThrow(),
  ]);
  return { rows, total };
}

export async function getSeatCounts(db: Kysely<Database>, eventId: string) {
  const rows = await db
    .selectFrom('rsvps')
    .select(['status', sql<number>`count(*)::int`.as('n')])
    .where('event_id', '=', eventId)
    .where('status', 'in', ['confirmed', 'waitlisted'])
    .groupBy('status')
    .execute();
  const count = (status: string) => rows.find((r) => r.status === status)?.n ?? 0;
  return { confirmed: count('confirmed'), waitlisted: count('waitlisted') };
}

export function update(
  db: Kysely<Database>,
  eventId: string,
  userId: string,
  body: z.infer<typeof UpdateEventBody>,
) {
  return db.transaction().execute(async (tx) => {
    const event = await lockEvent(tx, eventId);
    if (event.organizer_id !== userId) throw forbidden();
    assertNotStarted(event);

    // Check the merged result, so a lone endsAt can't land before the stored startsAt.
    const startsAt = body.startsAt ? new Date(body.startsAt) : event.starts_at;
    const endsAt = body.endsAt ? new Date(body.endsAt) : event.ends_at;
    const issues: ErrorDetail[] = [];
    if (endsAt <= startsAt)
      issues.push({ path: 'endsAt', message: 'endsAt must be after startsAt' });
    if (body.startsAt && startsAt <= new Date()) {
      issues.push({ path: 'startsAt', message: 'startsAt must be in the future' });
    }
    if (issues.length) throw validationError(issues);

    const confirmed = body.capacity === undefined ? 0 : await countConfirmed(tx, eventId);
    if (body.capacity !== undefined && body.capacity < confirmed) {
      throw conflict(
        'CAPACITY_BELOW_CONFIRMED',
        `Capacity ${body.capacity} is below the ${confirmed} confirmed RSVPs.`,
      );
    }

    // Kysely skips undefined values, so only the fields in the body change.
    const updated = await tx
      .updateTable('events')
      .set({
        title: body.title,
        description: body.description,
        location: body.location,
        starts_at: body.startsAt,
        ends_at: body.endsAt,
        capacity: body.capacity,
        updated_at: sql`now()`,
      })
      .where('id', '=', eventId)
      .returningAll()
      .executeTakeFirstOrThrow();

    if (body.capacity !== undefined && body.capacity > event.capacity) {
      await promote(tx, updated, body.capacity - confirmed);
    }
    return updated;
  });
}
