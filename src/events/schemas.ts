import type { Event } from '../db/types.js';
import { PageFields, text, z } from '../zod.js';

const datetime = z.iso.datetime({ offset: true });

const EventFields = z.object({
  title: text().trim().min(1).max(200),
  description: text().max(5000).nullable().optional(),
  location: text().max(500).nullable().optional(),
  startsAt: datetime,
  endsAt: datetime,
  capacity: z.int().min(1).max(10_000),
});

export const CreateEventBody = EventFields.refine(
  (e) => Date.parse(e.endsAt) > Date.parse(e.startsAt),
  { path: ['endsAt'], message: 'endsAt must be after startsAt' },
).refine((e) => Date.parse(e.startsAt) > Date.now(), {
  path: ['startsAt'],
  message: 'startsAt must be in the future',
});

export const UpdateEventBody = EventFields.partial().refine((e) => Object.keys(e).length > 0, {
  message: 'Provide at least one field to update',
});

export const ListEventsQuery = z
  .object({
    from: datetime.optional(),
    to: datetime.optional(),
    ...PageFields,
  })
  .refine((q) => !q.from || !q.to || Date.parse(q.from) <= Date.parse(q.to), {
    path: ['from'],
    message: 'from must not be after to',
  });

export const toEventResponse = (e: Event) => ({
  id: e.id,
  organizerId: e.organizer_id,
  title: e.title,
  description: e.description,
  location: e.location,
  startsAt: e.starts_at.toISOString(),
  endsAt: e.ends_at.toISOString(),
  capacity: e.capacity,
  createdAt: e.created_at.toISOString(),
  updatedAt: e.updated_at.toISOString(),
});

export const toEventDetailResponse = (
  e: Event,
  counts: { confirmed: number; waitlisted: number },
) => ({
  ...toEventResponse(e),
  confirmedCount: counts.confirmed,
  seatsLeft: e.capacity - counts.confirmed,
  waitlistCount: counts.waitlisted,
});
