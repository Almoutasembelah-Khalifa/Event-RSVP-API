import { OpenApiGeneratorV31, OpenAPIRegistry } from '@asteasolutions/zod-to-openapi';
import type { ZodType } from 'zod';
import { LoginBody, RegisterBody } from './auth/schemas.js';
import { CreateEventBody, ListEventsQuery, UpdateEventBody } from './events/schemas.js';
import { ListRsvpsQuery, PageQuery } from './rsvps/schemas.js';
import { IdParam, z } from './zod.js';

// Response shapes, for docs only. Request schemas are the ones the routes validate with.
const time = z.iso.datetime();
const User = z
  .object({ id: z.uuid(), email: z.email(), name: z.string(), createdAt: time })
  .openapi('User');
const Event = z
  .object({
    id: z.uuid(),
    organizerId: z.uuid(),
    title: z.string(),
    description: z.string().nullable(),
    location: z.string().nullable(),
    startsAt: time,
    endsAt: time,
    capacity: z.int(),
    createdAt: time,
    updatedAt: time,
  })
  .openapi('Event');
const EventDetail = Event.extend({
  confirmedCount: z.int(),
  seatsLeft: z.int(),
  waitlistCount: z.int(),
}).openapi('EventDetail');
const Rsvp = z
  .object({
    id: z.uuid(),
    eventId: z.uuid(),
    status: z.enum(['confirmed', 'waitlisted', 'cancelled']),
    waitlistPosition: z
      .int()
      .nullable()
      .openapi({ description: '1-based; null unless waitlisted' }),
    queuedAt: time,
    confirmedAt: time.nullable(),
    cancelledAt: time.nullable(),
  })
  .openapi('Rsvp');
const MyRsvp = Rsvp.extend({
  event: z.object({ id: z.uuid(), title: z.string(), startsAt: time }),
}).openapi('MyRsvp');
const EventRsvp = Rsvp.extend({ user: z.object({ id: z.uuid(), name: z.string() }) }).openapi(
  'EventRsvp',
);
const ErrorResponse = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: 'CAPACITY_BELOW_CONFIRMED' }),
      message: z.string(),
      details: z.array(z.object({ path: z.string(), message: z.string() })),
    }),
  })
  .openapi('ErrorResponse');

const paged = (item: ZodType) =>
  z.object({ data: z.array(item), page: z.int(), pageSize: z.int(), total: z.int() });
const json = (schema: ZodType, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const body = (schema: ZodType) => ({ body: json(schema, 'Request body') });
const errors = (...statuses: number[]) =>
  Object.fromEntries(statuses.map((s) => [s, json(ErrorResponse, `Error (${s})`)]));
const secured = [{ bearerAuth: [] }];

export function buildOpenApiDocument() {
  const registry = new OpenAPIRegistry();
  registry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
  });

  registry.registerPath({
    method: 'post',
    path: '/auth/register',
    tags: ['Auth'],
    request: body(RegisterBody),
    responses: {
      201: json(z.object({ user: User, token: z.string() }), 'Registered'),
      ...errors(400, 409, 429),
    },
  });
  registry.registerPath({
    method: 'post',
    path: '/auth/login',
    tags: ['Auth'],
    request: body(LoginBody),
    responses: {
      200: json(z.object({ token: z.string() }), 'Logged in'),
      ...errors(400, 401, 429),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/me',
    tags: ['Auth'],
    security: secured,
    responses: { 200: json(User, 'The signed-in user'), ...errors(401) },
  });
  registry.registerPath({
    method: 'get',
    path: '/me/rsvps',
    tags: ['RSVPs'],
    security: secured,
    request: { query: PageQuery },
    responses: { 200: json(paged(MyRsvp), 'Your active RSVPs'), ...errors(400, 401) },
  });
  registry.registerPath({
    method: 'post',
    path: '/events',
    tags: ['Events'],
    security: secured,
    request: body(CreateEventBody),
    responses: { 201: json(Event, 'Created'), ...errors(400, 401) },
  });
  registry.registerPath({
    method: 'get',
    path: '/events',
    tags: ['Events'],
    request: { query: ListEventsQuery },
    responses: { 200: json(paged(Event), 'Events by start time'), ...errors(400) },
  });
  registry.registerPath({
    method: 'get',
    path: '/events/{id}',
    tags: ['Events'],
    request: { params: IdParam },
    responses: { 200: json(EventDetail, 'The event with seat counts'), ...errors(400, 404) },
  });
  registry.registerPath({
    method: 'patch',
    path: '/events/{id}',
    tags: ['Events'],
    security: secured,
    description: 'Organizer only. Raising capacity promotes from the waitlist.',
    request: { params: IdParam, ...body(UpdateEventBody) },
    responses: { 200: json(EventDetail, 'Updated'), ...errors(400, 401, 403, 404, 409) },
  });
  registry.registerPath({
    method: 'post',
    path: '/events/{id}/rsvps',
    tags: ['RSVPs'],
    security: secured,
    description: 'Confirms if a seat is free, otherwise waitlists. Repeating it returns 200.',
    request: { params: IdParam },
    responses: {
      200: json(Rsvp, 'Your existing active RSVP'),
      201: json(Rsvp, 'New RSVP'),
      ...errors(400, 401, 404, 409),
    },
  });
  registry.registerPath({
    method: 'delete',
    path: '/events/{id}/rsvps/me',
    tags: ['RSVPs'],
    security: secured,
    description: 'Cancelling a confirmed RSVP promotes the oldest waitlisted one.',
    request: { params: IdParam },
    responses: { 200: json(Rsvp, 'Cancelled'), ...errors(400, 401, 404, 409) },
  });
  registry.registerPath({
    method: 'get',
    path: '/events/{id}/rsvps',
    tags: ['RSVPs'],
    security: secured,
    description: 'Organizer only.',
    request: { params: IdParam, query: ListRsvpsQuery },
    responses: {
      200: json(paged(EventRsvp), 'RSVPs in line order'),
      ...errors(400, 401, 403, 404),
    },
  });
  registry.registerPath({
    method: 'get',
    path: '/health',
    tags: ['Health'],
    responses: {
      200: json(z.object({ db: z.literal('ok') }), 'Healthy'),
      503: json(z.object({ db: z.literal('down') }), 'Database unreachable'),
    },
  });

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Event RSVP API', version: '1.0.0' },
  });
}
