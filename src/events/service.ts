import { sql, type Kysely } from 'kysely';
import type { Database, Event } from '../db/types.js';
import { notFound, validationError, type ErrorDetail } from '../errors.js';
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

export async function update(
  db: Kysely<Database>,
  event: Event,
  body: z.infer<typeof UpdateEventBody>,
) {
  // Check the merged result, so a lone endsAt can't land before the stored startsAt.
  const startsAt = body.startsAt ? new Date(body.startsAt) : event.starts_at;
  const endsAt = body.endsAt ? new Date(body.endsAt) : event.ends_at;
  const issues: ErrorDetail[] = [];
  if (endsAt <= startsAt) issues.push({ path: 'endsAt', message: 'endsAt must be after startsAt' });
  if (body.startsAt && startsAt <= new Date()) {
    issues.push({ path: 'startsAt', message: 'startsAt must be in the future' });
  }
  if (issues.length) throw validationError(issues);

  // Kysely skips undefined values, so only the fields in the body change.
  return db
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
    .where('id', '=', event.id)
    .returningAll()
    .executeTakeFirstOrThrow();
}
