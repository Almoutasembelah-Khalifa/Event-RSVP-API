# Event RSVP API

[![CI](https://github.com/Almoutasembelah-Khalifa/Event-RSVP-API/actions/workflows/ci.yml/badge.svg)](https://github.com/Almoutasembelah-Khalifa/Event-RSVP-API/actions/workflows/ci.yml)

A REST API where organizers publish events with a fixed number of seats and attendees RSVP. When an event is full, new RSVPs join a first-come-first-served waitlist. When a confirmed attendee cancels, or the organizer adds seats, the oldest waitlisted attendee is moved to confirmed and gets an email.

It's more than CRUD because of three problems:

- **Two people take the last seat at once.** Only one can get it; the other is waitlisted, never double-booked.
- **A cancellation causes a chain of changes.** The seat frees up, the next person moves up, and they get an email. A failed email never undoes the promotion.
- **The organizer changes the seat count.** Adding seats promotes from the waitlist. Lowering it below the confirmed count is refused, so nobody loses a seat.

Stack: Node.js 22, TypeScript, Express 5, PostgreSQL 16, Kysely, zod, Vitest, Postman/Newman. The full design is in [docs/designs/event-rsvp-api.md](docs/designs/event-rsvp-api.md).

## Quick start

```bash
docker compose up --build
```

This starts PostgreSQL and the API, runs the migrations, and serves the API on http://localhost:3000. No `.env` is needed: without an email key, emails are printed to the API log instead of sent.

- Interactive docs (Swagger UI): http://localhost:3000/docs
- OpenAPI spec: http://localhost:3000/openapi.json

To run the API outside Docker (with `npm run dev`), copy `.env.example` to `.env`, start only the database with `docker compose up -d db`, then run `npm run migrate` and `npm run dev`.

## Endpoints

| Method and path                              | Auth      | What it does                                                                       |
| -------------------------------------------- | --------- | ---------------------------------------------------------------------------------- |
| `POST /auth/register`                        | none      | Create an account; returns `{ user, token }`                                       |
| `POST /auth/login`                           | none      | Returns `{ token }` (JWT, 1 hour)                                                  |
| `GET /me`                                    | user      | The signed-in user                                                                 |
| `GET /me/rsvps`                              | user      | Your active RSVPs, with event title and `waitlistPosition`                         |
| `POST /events`                               | user      | Create an event                                                                    |
| `GET /events?from&to&page&pageSize`          | none      | List events by start time, paged and filtered by date                              |
| `GET /events/:id`                            | none      | An event plus `confirmedCount`, `seatsLeft`, `waitlistCount`                       |
| `PATCH /events/:id`                          | organizer | Update an event; raising capacity promotes from the waitlist                       |
| `POST /events/:id/rsvps`                     | user      | RSVP: 201 `confirmed` or `waitlisted`; repeating it returns 200 with the same RSVP |
| `DELETE /events/:id/rsvps/me`                | user      | Cancel your RSVP; a freed seat goes to the oldest waitlisted person                |
| `GET /events/:id/rsvps?status&page&pageSize` | organizer | The event's RSVPs in line order                                                    |
| `GET /health`                                | none      | `{ db: "ok" }`, or 503                                                             |

Send the token as `Authorization: Bearer <token>`. Every error has the same shape:

```json
{
  "error": {
    "code": "CAPACITY_BELOW_CONFIRMED",
    "message": "Capacity 5 is below the 8 confirmed RSVPs.",
    "details": []
  }
}
```

## Postman collection

`postman/` holds the collection and a local environment. Its folders run in order (Auth, Events, RSVP and waitlist, Errors) and chain together: test scripts save tokens and ids for the next request, and every request checks its status code and response body.

- **In the Postman app:** import both files, pick the "Event RSVP API - local" environment, and run the collection with the Collection Runner.
- **From the command line**, against a running stack:

  ```bash
  npm run postman
  ```

Each run uses fresh email addresses, so it can be repeated against the same database. Auth endpoints are rate-limited to 20 requests per 15 minutes per IP, and a run makes 4, so about 5 runs in a row is the limit; restart the API (`docker compose restart api`) to reset it. CI runs it with Newman against the Docker Compose stack on every push.

## Sending real emails

Emails go through [Resend](https://resend.com). Put your API key in `.env`:

```bash
EMAIL_API_KEY=re_...
EMAIL_FROM=onboarding@resend.dev
```

Then restart with `docker compose up --build`. Until you verify a domain with Resend, it only delivers from `onboarding@resend.dev` to your own Resend account address, so register the waitlisted attendee with that address.

## Running the tests

```bash
docker compose up -d db
```

```bash
npm test
```

Tests run against a real PostgreSQL in a separate `rsvp_test` database (created on first run), so they never touch your dev data. Set `TEST_DATABASE_URL` to use another server. `npm run lint`, `npm run typecheck` and `npm run build` are the other checks CI runs.

## Design decisions

**Locking instead of counters.** Every write that changes who holds a seat starts by locking the event row (`SELECT ... FOR UPDATE`), then counts the confirmed RSVPs inside that transaction. Writes to one event take turns, so two requests can't both take the last seat, and there's no stored counter that could drift from the real rows. `tests/concurrency.test.ts` sends 20 RSVPs at once for 1 seat and fails if the lock is removed.

**An outbox for email.** A promotion and its email row are saved in the same transaction, so both exist or neither does. A background worker sends pending rows after commit, tries each row up to 3 times in total when the provider returns 429, 5xx or times out (retrying after 1 minute, then 5 minutes), and marks the row `failed` after the third failure. Any other 4xx fails it right away. If the promoted attendee cancels before the email goes out, it isn't sent. A slow or failing provider can't block or roll back an RSVP. The row id is sent as Resend's `Idempotency-Key`, so a resend after a crash doesn't deliver a duplicate.

**Idempotent RSVPs.** Each user has at most one RSVP row per event (a unique constraint). Repeating an RSVP returns the existing one with 200 instead of creating a second. Cancelling keeps the row; RSVPing again re-activates it at the back of the line.
