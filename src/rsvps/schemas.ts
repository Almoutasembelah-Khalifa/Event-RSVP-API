import type { Rsvp } from '../db/types.js';
import { PageFields, z } from '../zod.js';

export const ListRsvpsQuery = z.object({
  status: z.enum(['confirmed', 'waitlisted', 'cancelled']).optional(),
  ...PageFields,
});

export const PageQuery = z.object(PageFields);

export type RsvpWithPosition = Rsvp & { waitlist_position: number | null };

export const toRsvpResponse = (r: RsvpWithPosition) => ({
  id: r.id,
  eventId: r.event_id,
  status: r.status,
  waitlistPosition: r.waitlist_position,
  queuedAt: r.queued_at.toISOString(),
  confirmedAt: r.confirmed_at?.toISOString() ?? null,
  cancelledAt: r.cancelled_at?.toISOString() ?? null,
});
