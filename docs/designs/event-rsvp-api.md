# Event RSVP API

## Overview

A REST API where organizers publish events with a fixed number of seats, and attendees RSVP. When an event is full, new RSVPs join a first-come-first-served waitlist. When a confirmed attendee cancels, or the organizer adds seats, the oldest waitlisted person is moved to confirmed and gets an email sent through an outside email provider's API. The project comes with an OpenAPI spec and a Postman collection that tests itself and runs in CI.

## The Problem

Events with a limited number of seats need a fair way to hand them out. A simple "check the count, then insert" lets two people take the last seat when their requests arrive at the same moment. When someone cancels, the freed seat should go to the next person waiting, and that person needs to find out.

The API has to handle these cases:
- **Two people take the last seat at once.** Only one can get it. The other must be waitlisted, not double-booked.
- **A cancellation causes a chain of changes.** The seat frees up, the next person in line moves up, and they get an email. These must happen in the right order, and a failed email must not undo the promotion.
- **The organizer changes the seat count.** Adding seats moves people up from the waitlist. Lowering it below the number already confirmed is refused, so no confirmed attendee loses their seat.

## Goals

*   **G1 — Seat limit holds when requests arrive together.** A test sends 20 RSVP requests at the same time to an event with 1 seat. Exactly 1 ends up confirmed and 19 end up waitlisted.
*   **G2 — The waitlist is fair and ordered.** Waitlisted RSVPs are promoted oldest first. Freeing a seat and promoting the next person happen in one database transaction.
*   **G3 — Email failure never corrupts RSVP state.** The promotion is saved before any email is attempted. A failed or slow provider call is recorded and retried up to 3 times. The promotion itself is never rolled back.
*   **G4 — Postman tests itself.** The collection covers every endpoint and uses environments (`baseUrl`, saved token, saved IDs). Requests chain together through test scripts. Each request checks the status code and response shape. The collection runs with Newman in GitHub Actions on every push.
*   **G5 — The API is documented and consistent.** There is an OpenAPI 3 spec, and every error uses one JSON format. The event list supports pagination and filtering by date.
*   **G6 — Anyone can run it with one command.** `docker compose up` starts the API and database. Without an email key, it logs emails instead of sending them, so it runs with no setup.
*   **G7 — RSVP requests are idempotent.** Sending the same user's RSVP twice for the same event returns the existing RSVP. It does not create a second one.
*   **G8 — The work is built in small steps over 2–3 days.** Each commit makes one change you can describe in a sentence, and the project keeps working after every commit (tests pass, the app starts). The work follows the schedule below.

## Non-Goals

*   No frontend. Postman and the OpenAPI docs are the interface.
*   No payments, tickets or seat maps. A seat is a count, not a location.
*   No recurring events.
*   No OAuth or social login: email and password with JWT only.
*   No general job-queue system. Email retries come from a small outbox table checked on a timer.
*   No HTML email templates. Plain text is enough.
*   Production hosting is optional, not a requirement. Running it locally is the baseline.

## Delivery Schedule (2–3 days)

**Commit rules**
*   One logical change per commit: a schema migration, one endpoint, one test file, one Postman folder. Don't mix a feature with a refactor.
*   Use Conventional Commits: `feat:`, `fix:`, `test:`, `docs:`, `chore:`, `refactor:`, `ci:`. Write the subject in the imperative, 72 characters or fewer, and add a body when the why isn't obvious.
*   Every commit leaves the project runnable. Tests may be incomplete, but they must not fail.
*   Fixes found during the work get their own `fix:` commits. They're expected.
*   Work on short feature branches (`feat/waitlist`, `feat/email-outbox`) merged into `main` with pull requests.

**Day 1 — Base and core data**
*   Project skeleton, linter, formatter, `.gitignore`, README stub
*   Docker Compose with the database; config loaded from environment variables
*   Users table plus sign-up and login (JWT)
*   Events table plus create, read, update and list endpoints, with pagination and date filtering
*   Shared error format
*   First tests (auth and events) and the GitHub Actions workflow running them
*   Postman: environment file and folders for auth and events, with test scripts

**Day 2 — RSVP rules (the hard part)**
*   RSVPs table with a unique (event, user) pair
*   RSVP endpoint that confirms or waitlists, with locking so two requests can't both take the last seat
*   Cancel endpoint that promotes the oldest waitlisted RSVP in the same transaction
*   Changing seat counts: adding seats promotes from the waitlist; lowering below the confirmed count follows the rule decided in Open Questions
*   Idempotent RSVP
*   The concurrency test (G1) and waitlist-order tests
*   Postman: RSVP and waitlist flow folder, chaining requests end to end

**Day 3 — Email integration, docs, polish**
*   Email outbox table; the promotion writes an outbox row in the same transaction
*   Provider client with a timeout; a log-only fallback when no API key is set
*   Timed retry worker (up to 3 attempts, then marked `failed`)
*   Tests for provider failure (G3), using a mocked provider
*   OpenAPI spec, and docs served by the app
*   Newman run added to CI against the Docker Compose stack
*   README: what it does, how to run it, how to use the Postman collection, design decisions (with a link to this doc)

If day 3 runs over, the third day can be split, but the order stays the same: rules before the integration, and the integration before polish.

## Open Questions

None open.

**Resolved**
*   **Email provider**: Resend. It supports `Idempotency-Key`, so a retried send after a crash doesn't send a duplicate. Until a domain is verified, it only sends from `onboarding@resend.dev` to the account owner's address.
*   **Stack**: TypeScript, Express 5, PostgreSQL 16, Kysely.
*   **Preventing double-booking**: lock the event row with `SELECT ... FOR UPDATE`.
*   **Capacity decrease**: lowering seats below the confirmed count is rejected with `409 CAPACITY_BELOW_CONFIRMED`. Confirmed attendees are never bumped.

## Critical User Journeys (CUJs)

### CUJ 1: RSVP with seats available
*   **Given**: An event with 10 seats and 3 confirmed RSVPs
*   **When**: A signed-in attendee sends `POST /events/{id}/rsvps`
*   **Then**: The API returns 201 with status `confirmed`, and the seats left drop to 6

### CUJ 2: RSVP to a full event
*   **Given**: An event with 2 seats, both confirmed
*   **When**: A third attendee RSVPs
*   **Then**: The API returns 201 with status `waitlisted` and `waitlistPosition: 1`

### CUJ 3: Cancellation promotes the waitlist
*   **Given**: A full event with one waitlisted attendee
*   **When**: A confirmed attendee cancels
*   **Then**: The waitlisted attendee becomes `confirmed`, an email row is queued, and the provider API gets a send request (or the email is logged when no key is set)

### CUJ 4: Two requests for the last seat at once
*   **Given**: An event with 1 seat left
*   **When**: Two attendees RSVP at the same moment
*   **Then**: One is `confirmed` and one is `waitlisted`. The event is never over its seat limit.

### CUJ 5: Email provider is down
*   **Given**: The provider returns 5xx or times out
*   **When**: A promotion happens
*   **Then**: The promotion stays saved, the email row records the failure and the attempt count, and it is retried up to 3 times before being marked `failed`

## Technical Plan (Architecture)

### Stack

| Concern | Choice | Why |
|---|---|---|
| Runtime | Node.js 22 LTS, TypeScript (strict mode) | Static types across the API and tests, and one language for the API, the tests and the Postman scripts |
| HTTP framework | Express 5 | Widely used. Errors thrown in async handlers reach the error middleware without extra wrappers |
| Database | PostgreSQL 16 | Row locks (`FOR UPDATE`, `SKIP LOCKED`) are what G1 and the outbox depend on |
| Query builder and migrations | Kysely + `pg`, Kysely `Migrator` | Typed SQL that keeps `.forUpdate()` / `.skipLocked()` visible in the code; no ORM layer hiding the locking |
| Validation | zod | One schema per request body or query, used for validation and to generate the OpenAPI spec |
| OpenAPI | `@asteasolutions/zod-to-openapi` + `swagger-ui-express` | Builds the spec from the same zod schemas, so docs and validation can't drift. Served at `/docs` and `/openapi.json` |
| Auth | `argon2` (argon2id) for passwords, `jsonwebtoken` (HS256, 1 hour expiry) | Standard and short; no refresh tokens (see Future Improvements) |
| Rate limiting | `express-rate-limit` on `/auth/*` only | Slows password guessing; nothing else needs it at this scale |
| Tests | Vitest + supertest against a real PostgreSQL | The locking can't be tested against mocks or SQLite |
| API tests | Postman collection v2.1 + Newman | G4 |
| Local run | Docker Compose (`api`, `db`) | G6 |
| CI | GitHub Actions | G4, G8 |

### Components

```text
                 ┌───────────────────────────── API process (Node) ─────────────────────────────┐
 Postman /       │                                                                              │
 Newman /  HTTP  │  Express app                                                                 │
 curl  ─────────►│   middleware: json → auth (JWT) → route → zod validate → error handler       │
                 │        │                                                                     │
                 │        ▼                                                                     │
                 │  services: auth · events · rsvps (+ promote) · outbox                        │
                 │        │  one Kysely transaction per write                                   │
                 │        ▼                                                                     │
                 │  Kysely ──────────────────────────────────────────────┐                      │
                 │                                                       │                      │
                 │  outbox worker (setInterval, every OUTBOX_POLL_MS) ───┤                      │
                 │        │                                              │                      │
                 └────────┼──────────────────────────────────────────────┼──────────────────────┘
                          │ HTTPS POST (5s timeout)                      ▼
                          ▼                                       PostgreSQL 16
                 Email provider API                      users · events · rsvps · email_outbox
                 (or console log when no key)
```

Layers stay thin. **Routes** handle HTTP: parse, validate, check the caller's rights, call a service, shape the response. **Services** hold the rules and own the transactions. There's no repository layer, because Kysely queries are already readable and one more layer would only pass calls through.

The outbox worker runs inside the API process. It starts from `server.ts`, not `app.ts`, so tests can build the app without a background timer and run the worker by hand. `FOR UPDATE SKIP LOCKED` makes it safe to run more than one API instance, though this project runs one.

### Data model

```text
users
  id             uuid  pk  default gen_random_uuid()
  email          text  unique (stored lower-cased)
  password_hash  text
  name           text
  created_at     timestamptz default now()

events
  id             uuid  pk
  organizer_id   uuid  fk → users.id
  title          text  (1–200 chars)
  description    text  nullable
  location       text  nullable
  starts_at      timestamptz
  ends_at        timestamptz   check (ends_at > starts_at)
  capacity       int           check (capacity > 0)
  created_at, updated_at  timestamptz
  index (starts_at)

rsvps
  id             uuid  pk
  event_id       uuid  fk → events.id
  user_id        uuid  fk → users.id
  status         text  check in ('confirmed','waitlisted','cancelled')
  queued_at      timestamptz   -- place in line; reset when a cancelled RSVP is re-activated
  confirmed_at   timestamptz nullable
  cancelled_at   timestamptz nullable
  created_at     timestamptz
  unique (event_id, user_id)
  index (event_id, status, queued_at, id)

email_outbox
  id               uuid  pk           -- also sent as the provider idempotency key
  rsvp_id          uuid  fk → rsvps.id
  to_email         text
  subject          text
  body             text
  status           text  check in ('pending','sent','failed')
  attempts         int   default 0
  last_error       text  nullable
  next_attempt_at  timestamptz default now()
  created_at, sent_at  timestamptz
  index (status, next_attempt_at)
```

Each user has one row per event. Cancelling sets `status = 'cancelled'` and doesn't delete the row. RSVPing again re-activates that row with a fresh `queued_at`, so they go to the back of the line. That keeps the unique constraint simple and keeps the history.

The confirmed count isn't stored. It's counted inside the locked transaction (`count(*) where event_id = $1 and status = 'confirmed'`, served by the index), so it can't drift from the rows.

### Endpoints

| Method and path | Auth | Success | Notable errors |
|---|---|---|---|
| `POST /auth/register` | none | 201 `{ user, token }` | 409 `EMAIL_TAKEN`, 400 |
| `POST /auth/login` | none | 200 `{ token }` | 401 `INVALID_CREDENTIALS` |
| `GET /me` | user | 200 user | 401 |
| `GET /me/rsvps` | user | 200 paged list, with event title and `waitlistPosition` | 401 |
| `POST /events` | user | 201 event | 400 |
| `GET /events?from&to&page&pageSize` | none | 200 `{ data, page, pageSize, total }` | 400 |
| `GET /events/:id` | none | 200 event plus `confirmedCount`, `seatsLeft`, `waitlistCount` | 404 |
| `PATCH /events/:id` | organizer | 200 event (a capacity increase promotes from the waitlist) | 403, 404, 409 `CAPACITY_BELOW_CONFIRMED` |
| `POST /events/:id/rsvps` | user | 201 new, or 200 existing active RSVP (G7): `{ id, status, waitlistPosition }` | 404, 409 `EVENT_STARTED` |
| `DELETE /events/:id/rsvps/me` | user | 200 cancelled RSVP | 404 `RSVP_NOT_FOUND`, 409 `EVENT_STARTED` |
| `GET /events/:id/rsvps?status&page&pageSize` | organizer | 200 paged list | 403, 404 |
| `GET /health` | none | 200 `{ db: "ok" }` | 503 |
| `GET /docs`, `GET /openapi.json` | none | Swagger UI / spec | — |

Rules: `pageSize` defaults to 20 with a max of 100. Times are ISO 8601 in UTC. After an event's `starts_at`, nobody can RSVP or cancel. Organizers may RSVP to their own events. Deleting events is out of scope.

**Error format** (G5). Every non-2xx response has this shape:

```json
{ "error": { "code": "CAPACITY_BELOW_CONFIRMED", "message": "Capacity 5 is below the 8 confirmed RSVPs.", "details": [] } }
```

`details` lists each failed field for 400 `VALIDATION_ERROR`. Unknown errors return 500 `INTERNAL` with a fixed message. The real error goes to the log, never to the client.

### RSVP, cancel and promotion (the locking)

Every write that changes who holds a seat runs in one transaction that starts by locking the event row. That makes writes to one event take turns, which is what G1 and G2 rely on.

```text
rsvp(eventId, userId):
  BEGIN
    event = SELECT * FROM events WHERE id = eventId FOR UPDATE      -- 404 if missing
    if event.starts_at <= now(): 409 EVENT_STARTED
    existing = SELECT * FROM rsvps WHERE event_id = eventId AND user_id = userId
    if existing.status in (confirmed, waitlisted): return existing, 200   -- G7
    confirmed = count confirmed rsvps for eventId
    status = confirmed < event.capacity ? confirmed : waitlisted
    insert new row, or re-activate the cancelled row (queued_at = now())
  COMMIT
  return row + waitlistPosition, 201

cancel(eventId, userId):
  BEGIN
    lock event (as above); 409 if started
    rsvp = the caller's active RSVP                       -- 404 if none
    set rsvp.status = cancelled, cancelled_at = now()
    if it was confirmed: promote(tx, eventId, 1)
  COMMIT

updateEvent(eventId, changes):
  BEGIN
    lock event
    if changes.capacity < confirmed count: 409 CAPACITY_BELOW_CONFIRMED
    apply changes
    if capacity went up: promote(tx, eventId, newCapacity - confirmed)
  COMMIT

promote(tx, eventId, n):
  rows = SELECT waitlisted rsvps for eventId ORDER BY queued_at, id LIMIT n
  for each row: set confirmed, confirmed_at = now()
                INSERT email_outbox (pending) for that user     -- same transaction
```

`waitlistPosition` = 1 + the number of waitlisted RSVPs on the event that come before this one (`queued_at`, then `id`). It's computed when read, not stored, so promotions never have to renumber anyone.

```mermaid
sequenceDiagram
    participant A as Attendee A (confirmed)
    participant API
    participant DB as PostgreSQL
    participant W as Outbox worker
    participant P as Email provider
    A->>API: DELETE /events/42/rsvps/me
    API->>DB: BEGIN #59; SELECT event 42 FOR UPDATE
    API->>DB: A → cancelled
    API->>DB: oldest waitlisted (B) → confirmed
    API->>DB: INSERT email_outbox (to B, pending)
    API->>DB: COMMIT
    API-->>A: 200 cancelled
    Note over W: next tick (every 5s)
    W->>DB: SELECT pending FOR UPDATE SKIP LOCKED
    W->>P: POST /emails (Idempotency-Key = outbox id)
    alt 2xx
        W->>DB: status = sent
    else 429 / 5xx / timeout
        W->>DB: attempts+1, next_attempt_at = later (failed after 3)
    else other 4xx
        W->>DB: status = failed (won't succeed on retry)
    end
```

### Email outbox (G3)

*   **Why an outbox.** The promotion and the email row are saved in one transaction, so both exist or neither does. The provider is called only after commit, by the worker. A slow or failing provider can't block or roll back an RSVP request.
*   **Worker tick.** In one transaction: select up to 10 rows where `status = 'pending' AND next_attempt_at <= now()`, oldest first, `FOR UPDATE SKIP LOCKED`. Send each one, update its row, commit.
*   **Retry rules.** A 2xx response marks the row `sent`. A 429, 5xx, network error or timeout increments `attempts` and sets `next_attempt_at` to now + 1 minute, then + 5 minutes. After the 3rd failed attempt the row is marked `failed`. Any other 4xx (a bad address, a bad key) marks it `failed` right away. `last_error` stores the status code and the first 500 characters of the response.
*   **At-least-once delivery.** If the provider accepts the email but the process dies before the row is updated, the email goes out again on the next tick. Sending the outbox `id` as the `Idempotency-Key` makes the provider drop the duplicate, if it supports that header.
*   **Known limit.** The tick holds its transaction open during the HTTP calls: at most 10 × 5 s. That's fine for one process at this scale. Fixing it would mean a `sending` status plus recovery for stuck rows, which isn't worth the code here.
*   **`EmailSender` interface.** It has one method, `send({ to, subject, text, idempotencyKey })`, and it returns a result or throws an error with an HTTP status. It has three implementations: the provider client (uses `fetch` with `AbortSignal.timeout(5000)`, no SDK, so the HTTP call stays visible), `ConsoleSender` (used when `EMAIL_API_KEY` isn't set, G6), and a fake sender for tests.

### Configuration

All config comes from environment variables, checked with zod at startup. The process exits with a clear message if one is missing.

| Variable | Required | Default |
|---|---|---|
| `DATABASE_URL` | yes | — |
| `JWT_SECRET` | yes (≥ 32 chars) | — |
| `PORT` | no | `3000` |
| `EMAIL_API_KEY` | no | unset → `ConsoleSender` |
| `EMAIL_FROM` | when key set | — |
| `OUTBOX_POLL_MS` | no | `5000` |

`.env.example` is committed, and `.env` is ignored by git.

### Postman collection (G4)

*   **Files.** `postman/event-rsvp.postman_collection.json` and `postman/local.postman_environment.json`, with `baseUrl`, plus variables the scripts fill in: `organizerToken`, `attendeeAToken`, `attendeeBToken`, `eventId`.
*   **Folders, run in order.**
    1. **Auth:** register three users with unique emails from a pre-request script, then log in. Test scripts save the tokens.
    2. **Events:** create an event with `capacity: 1`, get it, list it with paging and date filters, and check that PATCH by a non-organizer returns 403.
    3. **RSVP and waitlist:** A RSVPs (confirmed), A RSVPs again (200, same id), B RSVPs (waitlisted, position 1), A cancels, `GET /me/rsvps` as B shows confirmed, lowering capacity to 0 returns 400, raising capacity to 2 works.
    4. **Errors:** a missing token gives 401, a bad body gives 400 with `details`, an unknown id gives 404. Each response is checked against the error format.
*   **Every request** checks the status code, that `Content-Type` is JSON, and the key fields of the response body.
*   **CI** runs `newman run` against the Compose stack, with the `cli` and `junit` reporters. The JUnit file is uploaded as a build artifact.

### Testing

*   **Vitest + supertest** run against a real PostgreSQL. Locally that's the Compose `db` service; in CI it's a `postgres:16` service container. Migrations run once before the tests, and tables are emptied before each test file.
*   **Concurrency test (G1).** Create a 1-seat event and 20 users. Fire 20 `POST /rsvps` at once with `Promise.all`. Assert 1 `confirmed`, 19 `waitlisted`, and `confirmed count ≤ capacity` in the database. Run it 5 times in a loop to catch timing bugs that only show up sometimes.
*   **Outbox tests (G3)** use the fake sender to simulate success, a 503 three times, a 400, and a timeout. They call one worker tick by hand and check `status`, `attempts` and `next_attempt_at`.

### Security

Password hashes are never returned, and the error middleware strips internal errors. Organizer-only routes check `event.organizer_id === req.user.id` and return 403. `/auth/*` is rate-limited. The JWT secret and email key come only from the environment. Rows are fetched by id only after an auth check where the route needs one.

## Alternatives Considered

Each group below covers one decision: the options weighed and why each was rejected.

### Outside integration

#### Alternative A: Outgoing webhooks to organizers
*   **Pros**: Organizers get changes pushed to their own systems, with HMAC request signing and delivery retries.
*   **Cons**: It needs a retry queue that can grow into a general job system. Organizers would also need a receiving server to test against.
*   **Reason for Rejection**: Rejected: an email on promotion is the natural event for this domain and needs less infrastructure.

#### Alternative B: No outside API
*   **Pros**: The smallest scope.
*   **Cons**: A promoted attendee wouldn't know they got a seat unless they checked the API.
*   **Reason for Rejection**: Rejected: telling people about a promotion is part of the feature.

### Stack

#### Alternative C: Python + FastAPI + SQLAlchemy
*   **Pros**: The OpenAPI spec is generated for free, and `with_for_update()` gives row locking.
*   **Cons**: Async SQLAlchemy sessions are easy to misuse, and the concurrency test needs careful handling of the event loop.
*   **Reason for Rejection**: Rejected: TypeScript preferred.

#### Alternative D: Java + Spring Boot + JPA
*   **Pros**: Common in industry, with built-in pessimistic locking.
*   **Cons**: Setup code takes up much of the 3 days.
*   **Reason for Rejection**: Rejected: TypeScript preferred, and the schedule is too tight.

#### Alternative E: Fastify, NestJS or Hono instead of Express
*   **Pros**: Fastify has schema validation built in. NestJS generates OpenAPI from decorators and gives a fixed structure. Hono gets validation and OpenAPI from one zod schema.
*   **Cons**: Fastify and Hono are less widely used than Express. NestJS adds a lot of generated code and patterns to learn.
*   **Reason for Rejection**: Rejected: Express 5 is the most widely used, and it adds little framework-generated code.

### Preventing double-booking

#### Alternative F: `confirmed_count` counter with a conditional UPDATE
*   **Pros**: No explicit lock, and it's the fastest option.
*   **Cons**: The counter can drift from the real rows whenever a code path changes RSVPs without updating it. Cancelling and promoting would have to keep it balanced by hand.
*   **Reason for Rejection**: Rejected: locking the row and counting real rows can't drift, and it's simpler to explain.

#### Alternative G: SERIALIZABLE isolation with retries
*   **Pros**: No locking code to write. PostgreSQL detects the conflicts.
*   **Cons**: The 20-request test causes many aborts (`40001`) and retries, the results are hard to reproduce, and retries can run out.
*   **Reason for Rejection**: Rejected: the behavior is less predictable exactly where G1 needs to be predictable.

### Smaller technical choices

#### Alternative H: Prisma ORM
*   **Pros**: Popular, with a pleasant schema and migration workflow.
*   **Cons**: It has no `FOR UPDATE` or `SKIP LOCKED` in its query API. The two queries that matter most would be raw SQL strings, outside the type checks.
*   **Reason for Rejection**: Rejected: Kysely keeps the locking typed and visible.

#### Alternative I: Redis job queue (BullMQ) or a separate worker container
*   **Pros**: Built-in retries, backoff and a dashboard. Scales to many workers.
*   **Cons**: Adds Redis as a second data store. The email job would also no longer be in the same transaction as the promotion, which breaks G3's "both or neither".
*   **Reason for Rejection**: Rejected: the PostgreSQL outbox keeps the promotion and the email in one transaction with no new infrastructure. This matches the "no job-queue system" non-goal.

#### Alternative J: The provider's SDK instead of `fetch`
*   **Pros**: Less code, with typed responses.
*   **Cons**: It hides the HTTP request, the status codes and the timeout handling, which the outbox retry rules depend on.
*   **Reason for Rejection**: Rejected: the retry rules need the raw status codes and timeout errors, so the HTTP call stays in the code.

#### Alternative K: A hand-written OpenAPI file
*   **Pros**: Full control over the wording and examples.
*   **Cons**: It drifts from the zod validation as the endpoints change.
*   **Reason for Rejection**: Rejected: generating it from zod gives one source of truth.

#### Alternative L: Cursor pagination
*   **Pros**: Stable pages while rows are being added, and quick on deep pages.
*   **Cons**: More code, and harder to explain in Postman. Offset paging is fine for a few thousand events.
*   **Reason for Rejection**: Rejected: listed as a future improvement.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy**: See the Security section in the Technical Plan. The only secrets are `JWT_SECRET` and `EMAIL_API_KEY`, both read from the environment and never committed. Emails contain the event title and time, never another attendee's details.
*   **Performance**: Writes to one event wait on that event's row lock. Writes to different events don't block each other. No targets beyond the tests passing, and no load testing.
*   **Rollout & Rollback**: Not applicable. Each migration is a new file, and migrations are never edited after they're committed.

--------------------------------------------------------------------------------

### Future Improvements

*   **Refresh tokens**: short-lived access tokens plus a refresh-token rotation endpoint.
*   **Cursor pagination** for `/events` and the RSVP lists.
*   **Outbox `sending` status**: claim rows, commit, send outside the transaction, and recover stuck rows on a timer. Removes the open-transaction-during-HTTP limit.
*   **Resend delivery webhooks**: receive bounce and delivery events and store them on the outbox row.
*   **Event cancellation by the organizer**, emailing every confirmed attendee.
*   **Hosting** on a free tier (Render, Fly.io), with the Postman environment pointing at it.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

All paths below are relative to the repository root. The package manager is npm, and the Node version is pinned in `.nvmrc` (`22`). Items are grouped by Delivery Schedule day. Each item is one commit unless its heading lists more.

### Target Files to Create/Modify

#### Day 1 — Base and core data

##### 0. Git repository (Setup)
*   **Type / Scope**: Repository setup.
*   **Proposed Changes**: `git init`, then commit `docs/designs/event-rsvp-api.md` as it is (`docs: add design doc`) as the first commit. Create the GitHub repository and push `main`. Feature branches start from here.

##### 1. `package.json`, `package-lock.json`, `.nvmrc`, `tsconfig.json`, `tsconfig.test.json` (Create)
*   **Type / Scope**: Build configuration.
*   **Proposed Changes**: `"type": "module"`. Scripts:
    *   `dev`: `node --env-file-if-exists=.env --watch --import tsx src/server.ts`
    *   `build`: `tsc`
    *   `start`: `node dist/server.js`
    *   `migrate`: `node --env-file-if-exists=.env --import tsx src/db/migrate.ts`
    *   `test`: `vitest run`
    *   `typecheck`: `tsc -p tsconfig.test.json`
    *   `lint`: `eslint .`
    *   `format`: `prettier --write .`
    *   `postman`: `newman run postman/event-rsvp.postman_collection.json -e postman/local.postman_environment.json`

    `--env-file-if-exists` (Node 22.9 or later) loads `.env` when running outside Docker.

    Dependencies: `express@5`, `kysely`, `pg`, `zod@^4`, `@asteasolutions/zod-to-openapi@^8`, `swagger-ui-express`, `jsonwebtoken`, `argon2`, `express-rate-limit@^7`. Dev dependencies: `typescript`, `tsx`, `vitest`, `supertest`, `newman`, `eslint`, `@eslint/js`, `typescript-eslint`, `prettier`, `@types/express`, `@types/pg`, `@types/jsonwebtoken`, `@types/swagger-ui-express`, `@types/supertest`, `@types/node`. tsconfig: `strict`, `module`/`moduleResolution` `NodeNext`, `target` `ES2023`, `outDir` `dist`, `rootDir` `src`, `include: ["src"]`. `tsconfig.test.json` extends it with `noEmit: true`, `rootDir: "."` and `include: ["src", "tests", "vitest.config.ts"]`. Vitest does not type-check, so `typecheck` is what covers the tests. With NodeNext, relative imports end in `.js`.
*   **Why**: The skeleton commit. Every later commit builds on it.

##### 2. `eslint.config.js`, `.prettierrc`, `.gitignore`, `.dockerignore`, `.env.example` (Create)
*   **Type / Scope**: Tooling configuration.
*   **Proposed Changes**: ESLint flat config with `{ ignores: ['dist', 'newman'] }`, then `@eslint/js` recommended and `typescript-eslint` recommended. Prettier: single quotes, trailing commas, print width 100. `.gitignore`: `node_modules`, `dist`, `.env`, `newman/`, `.DS_Store`. `.env.example` lists every variable from the Configuration table, with placeholder values, and `DATABASE_URL=postgres://postgres:postgres@localhost:5432/rsvp` for running outside Docker.
*   **Why**: Keeps formatting changes out of feature commits.

##### 3. `README.md` (Create, a stub that grows on Day 3)
*   **Type / Scope**: Documentation.
*   **Proposed Changes**: Title, a one-paragraph description and "Status: in progress".

##### 4. `src/config.ts` (Create)
*   **Type / Scope**: TypeScript module.
*   **Proposed Changes**: A zod schema for `process.env` covering the Configuration table, with `z.coerce.number()` for `PORT` and `OUTBOX_POLL_MS`. It refines that `EMAIL_FROM` is set when `EMAIL_API_KEY` is. It exports `loadConfig(): Config`, which prints each failing variable and exits with code 1 when the check fails.
*   **Why**: Missing config fails at startup, not partway through a request.

##### 5. `Dockerfile`, `docker-compose.yml` (Create)
*   **Type / Scope**: Container configuration.
*   **Proposed Changes**:
    *   **Dockerfile:** two stages on `node:22-slim`. The first runs `npm ci` and `npm run build`. The second has production dependencies and `dist/` only, runs as the `node` user, and uses `CMD ["sh", "-c", "node dist/db/migrate.js && node dist/server.js"]`.
    *   **`db` service:** `postgres:16` with `POSTGRES_USER=postgres`, `POSTGRES_PASSWORD=postgres` and `POSTGRES_DB=rsvp`, a health check of `pg_isready`, a volume `pgdata`, and port `5432` exposed for local tests.
    *   **`api` service:** built from the Dockerfile, `depends_on: db: condition: service_healthy`, port `3000:3000`, and `env_file: .env` set to `required: false`.
        *   Its health check is `["CMD", "node", "-e", "fetch('http://localhost:3000/health').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]`, with `interval: 5s`, `retries: 10` and `start_period: 10s`. The slim image has no `curl`.
        *   Its `environment` sets `DATABASE_URL: postgres://postgres:postgres@db:5432/rsvp` always, because a host `.env` would point at `localhost`. It sets `JWT_SECRET: ${JWT_SECRET:-dev-only-secret-not-for-production-000}`, so `docker compose up` works with no `.env` (G6) and a `JWT_SECRET` in `.env` still wins.
*   **Why**: G6, and CI reuses it for Newman.

##### 6. `src/db/types.ts`, `src/db/index.ts`, `src/db/migrator.ts`, `src/db/migrate.ts` (Create)
*   **Type / Scope**: Database access.
*   **Proposed Changes**:
    *   **`types.ts`:** the Kysely `Database` interface, one table interface per table, using `Generated<>` for defaulted columns. Each table interface is added in the same commit as its migration.
    *   **`index.ts`:** `createDb(url): Kysely<Database>` using `PostgresDialect` with a `pg.Pool` (default size). Every count in the project is written `sql<number>\`count(*)::int\``, so `pg` returns a number, not a string.
    *   **`migrator.ts`:** `migrateToLatest(db)` runs Kysely's `Migrator` with `FileMigrationProvider` over `src/db/migrations` (or `dist/db/migrations` when compiled, resolved from `import.meta.url`). It returns the results and throws on error.
    *   **`migrate.ts`:** the command-line wrapper. It reads only `DATABASE_URL` (not `loadConfig`, so migrations don't need `JWT_SECRET`), calls `migrateToLatest`, prints each migration's result and exits with code 1 on error.
*   **Why**: One place creates the connection, and migrations run the same way locally, in Docker, in CI and in the test setup.

##### 7. `src/db/migrations/001_users.ts` (Create), `src/db/types.ts` (Modify)
*   **Type / Scope**: Migration.
*   **Proposed Changes**: The `users` table as in the Data model. `down` drops it.
    *   **Schema rules for every migration:** each `id` defaults to `gen_random_uuid()`. `created_at`, `updated_at` and `queued_at` default to `now()`. Every column not marked nullable is `NOT NULL`. Foreign keys use `ON DELETE RESTRICT`. `updated_at` is set by the service on update, with no trigger. Columns with a default use `Generated<>` in `types.ts`.

##### 8. `src/errors.ts`, `src/middleware/errorHandler.ts` (Create)
*   **Type / Scope**: Error handling.
*   **Proposed Changes**:
    *   **`errors.ts`:** `class AppError extends Error { status; code; details }`, plus small factories: `notFound(code, msg)`, `conflict(code, msg)`, `forbidden()` (403 `FORBIDDEN`), `unauthenticated()` (401 `UNAUTHENTICATED`). Unknown events return 404 `EVENT_NOT_FOUND`.
    *   **`errorHandler.ts`:** an Express error middleware that maps:
        *   `AppError` → its status and code
        *   `ZodError` → 400 `VALIDATION_ERROR`, with `details: [{ path: issue.path.join('.'), message }]`
        *   a body-parser error (it has a `type` and a 4xx `status`) → that status, with `INVALID_JSON` for `entity.parse.failed`, `PAYLOAD_TOO_LARGE` for `entity.too.large`, otherwise `BAD_REQUEST`
        *   anything else → 500 `INTERNAL`, logged with `console.error`

    Also a `notFoundHandler` that returns 404 `ROUTE_NOT_FOUND` for unknown routes.
*   **Why**: G5 needs one error format. Handlers parse with `Schema.parse(req.body)` and let the `ZodError` reach this middleware, so there's no separate validation middleware. Express 5's `req.query` is a read-only getter, so parsed query values stay in local variables instead of being written back onto the request.

##### 9. `src/zod.ts`, `src/app.ts`, `src/server.ts`, `src/types/express.d.ts` (Create)
*   **Type / Scope**: App wiring.
*   **Proposed Changes**:
    *   **`zod.ts`:** calls `extendZodWithOpenApi(z)` once and re-exports `z`. Every schema file imports `z` from here, never from `zod` directly, so the `.openapi()` calls work. It also exports `IdParam = z.object({ id: z.uuid() })`, which every `/:id` route parses, so a malformed id returns 400 instead of a database error.
    *   **`app.ts`:** `createApp({ db, jwtSecret, authRateLimit = true }): Express`. It uses `express.json({ limit: '100kb' })`, adds `GET /health` (runs `select 1`; returns 503 with `{ db: "down" }` on error), then the not-found handler, then the error handler. Items 10, 12 and 19 mount their routers before the not-found handler. `/health` is the one route outside the error format: its body is a health status, not an API error.
        *   Router factories take what they need as arguments: `createAuthRouter({ db, jwtSecret, authRateLimit })`, `createEventsRouter({ db, auth })` and `createRsvpsRouter({ db, auth })`, where `auth = requireAuth(jwtSecret)`. There's no dependency-injection container.
    *   **`server.ts`:** `loadConfig` → `createDb` → `createApp` (passing `config.JWT_SECRET`) → `listen`. On `SIGTERM`/`SIGINT` it closes the server, then calls `db.destroy()`. Worker start-up is added on Day 3.
    *   **`express.d.ts`:** declaration merging that adds `user?: { id: string; email: string }` to `Express.Request`.

##### 10. `src/auth/schemas.ts`, `src/auth/service.ts`, `src/auth/routes.ts`, `src/middleware/auth.ts` (Create), `src/app.ts` (Modify; two commits: register/login, then `requireAuth` + `/me`)
*   **Type / Scope**: Feature module.
*   **Proposed Changes**:
    *   **Schemas:** `RegisterBody` (email as `z.email()`, password 8–72 chars, name 1–100) and `LoginBody`. Both lower-case the email (`z.email().toLowerCase()`). `UserResponse` is `{ id, email, name, createdAt }`.
    *   **Service:**
        *   `register`: hash the password with `argon2.hash` (argon2id defaults) and insert. A PostgreSQL error code `23505` becomes 409 `EMAIL_TAKEN`.
        *   `login`: fetch by email and check with `argon2.verify`. Both "no user" and "wrong password" return the same 401 `INVALID_CREDENTIALS`.
        *   `signToken(user)`: `jwt.sign({ sub, email }, secret, { expiresIn: '1h' })`.
    *   **Routes:** `POST /auth/register` and `POST /auth/login`, behind `rateLimit({ windowMs: 15 * 60_000, limit: 20, handler })` when `authRateLimit` is true, plus `GET /me`. The limiter's `handler` sends 429 `RATE_LIMITED` in the error format.
    *   **`requireAuth(jwtSecret)`:** returns middleware that reads `Authorization: Bearer <token>` and runs `jwt.verify` with `algorithms: ['HS256']`. On success it sets `req.user`. On any failure it returns 401 `UNAUTHENTICATED`.
*   **Why**: Login comes first because every RSVP needs a user.

##### 11. `src/db/migrations/002_events.ts` (Create), `src/db/types.ts` (Modify)
*   **Type / Scope**: Migration.
*   **Proposed Changes**: The `events` table with the checks and the `starts_at` index from the Data model.

##### 12. `src/events/schemas.ts`, `src/events/service.ts`, `src/events/routes.ts` (Create), `src/app.ts` (Modify; commits: create+get, list with paging/filters, update)
*   **Type / Scope**: Feature module.
*   **Proposed Changes**:
    *   **Schemas:**
        *   `EventFields`: a plain `z.object` with title, optional description and location, `startsAt`/`endsAt` as `z.iso.datetime()`, and capacity as an int from 1 to 10,000.
        *   `CreateEventBody`: `EventFields`, refined so that `endsAt > startsAt` and `startsAt > now`.
        *   `UpdateEventBody`: `EventFields.partial()`, refined to have at least one key, so an empty body returns 400.
        *   `ListEventsQuery`: `from`, `to`, `page` (default 1) and `pageSize` (default 20, max 100), each coerced. `from` and `to` filter `starts_at >= from AND starts_at < to`. `from > to` returns 400.
        *   `EventResponse`: `{ id, organizerId, title, description, location, startsAt, endsAt, capacity, createdAt, updatedAt }`. Item 20 adds `confirmedCount`, `seatsLeft` and `waitlistCount` to the `GET /events/:id` and `PATCH` responses.
        *   `Paged(item)`: builds `{ data, page, pageSize, total }`.
        *   Each module's `schemas.ts` exports a `toXResponse(row)` mapper from snake_case rows to these camelCase shapes, with times as ISO strings.
    *   **Service:**
        *   `create`
        *   `getById`: returns the event row. Item 20 adds the seat counts.
        *   `list`: a filtered `select`, plus a separate `count(*)` for `total`, ordered by `starts_at, id`.
        *   `update`: merges the body onto the stored row and checks that the merged `endsAt > startsAt` and that a changed `startsAt` is in the future. A failure returns 400 `VALIDATION_ERROR`, never a database error. It sets `updated_at = now()`. Item 20 adds the lock, the started-event check and the capacity rules.
    *   **Routes:** parse `:id` with `IdParam`, and check the organizer with `event.organizer_id !== req.user.id` → 403.
*   **Why**: Events are the resource the rules hang on. Capacity rules and seat counts need the `rsvps` table, which arrives on Day 2.

##### 13. `vitest.config.ts`, `tests/globalSetup.ts`, `tests/helpers.ts` (Create)
*   **Type / Scope**: Test infrastructure.
*   **Proposed Changes**:
    *   **`vitest.config.ts`:** `fileParallelism: false` (the test files share one database), `globalSetup`, and `testTimeout: 20000`. Tests read `TEST_DATABASE_URL` and fall back to `postgres://postgres:postgres@localhost:5432/rsvp_test`. They never read `DATABASE_URL` or `.env`, so a test run can't truncate the dev database.
    *   **`globalSetup.ts`:** connects to the `postgres` database on the same server and runs `select 1 from pg_database where datname = $1` for the database named in `TEST_DATABASE_URL`. It runs `CREATE DATABASE` if that database is missing, then calls `migrateToLatest`.
    *   **`helpers.ts`:**
        *   `makeApp()`: calls `createApp({ db, jwtSecret: TEST_JWT_SECRET, authRateLimit: false })` and returns `{ app, db }`. `TEST_JWT_SECRET` is an exported constant of at least 32 characters.
        *   `resetDb(db)`: `TRUNCATE events, users CASCADE`. Items 17 and 24 add `rsvps` and `email_outbox` to this list in the same commit as their migration.
        *   `registerUser(app, overrides?)`: returns `{ token, user }`, with a unique email from a counter.
        *   `createEvent(app, token, overrides?)`.
        *   Each test file calls `afterAll(() => db.destroy())`, so Vitest doesn't hang on open connections.

##### 14. `tests/auth.test.ts`, `tests/events.test.ts` (Create; one commit each)
*   **Type / Scope**: Integration tests.
*   **Proposed Changes**:
    *   **Auth:**
        *   register: 201, with no `password_hash` in the body
        *   a duplicate email: 409
        *   login with the wrong password: 401
        *   `/me` with no token, a bad token and an expired token (signed with `expiresIn: -1`): all 401
        *   bad JSON: 400 `INVALID_JSON`
        *   with `authRateLimit: true`, the 21st auth request returns 429 `RATE_LIMITED` in the error format
    *   **Events:**
        *   create, then get
        *   validation errors return `details`
        *   `endsAt` before `startsAt`: 400
        *   a past `startsAt` on create: 400
        *   list paging returns the right `total` and page sizes
        *   `pageSize=101`: 400
        *   `from`/`to` filters work
        *   PATCH by a non-organizer: 403
        *   PATCH with only an `endsAt` earlier than the stored `startsAt`: 400
        *   an unknown id: 404
        *   a malformed id: 400

##### 15. `.github/workflows/ci.yml` (Create)
*   **Type / Scope**: CI.
*   **Proposed Changes**: Triggered on `push` and `pull_request`. Job `check`: setup-node 22 with npm cache, `npm ci`, `lint`, `typecheck`. Job `test`: a `postgres:16` service with `POSTGRES_PASSWORD=postgres`, a health check and port 5432, `TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/rsvp_test`, and `npm test`. Job `postman` is added on Day 3.

##### 16. `postman/event-rsvp.postman_collection.json`, `postman/local.postman_environment.json` (Create; Auth and Events folders)
*   **Type / Scope**: API test suite.
*   **Proposed Changes**:
    *   **Collection variables:** `runId`, set to `Date.now()` with `pm.collectionVariables.set` in the first Auth request's pre-request script, on every run. The Postman app keeps collection variables between runs, so setting it only when empty would reuse emails.
    *   **Register requests:** use `organizer-{{runId}}@example.com`, `attendee-a-{{runId}}@example.com` and `attendee-b-{{runId}}@example.com`.
    *   **Extra requests:** the Auth folder also calls `GET /me`. The Events folder also calls `GET /health`.
    *   **Test scripts:** `pm.test` blocks check the status code and the JSON content type, then `pm.environment.set` saves the tokens and `eventId`.
    *   **Auth header:** set at the collection level as Bearer `{{token}}`. Each request sets `token` from the right user in its pre-request script.
    *   **Environment:** `baseUrl = http://localhost:3000`. Scripts also set `token` (the current caller) and `rsvpId` (for the idempotency check) as environment variables, along with the ones listed in the Technical Plan.
*   **Why**: G4. These files are exported from the Postman app and committed, then updated each time a folder is added.

#### Day 2 — RSVP rules

##### 17. `src/db/migrations/003_rsvps.ts` (Create), `src/db/types.ts`, `tests/helpers.ts` (Modify)
*   **Type / Scope**: Migration.
*   **Proposed Changes**: The `rsvps` table with the status check, `unique (event_id, user_id)` and the index `(event_id, status, queued_at, id)`. `resetDb` adds `rsvps`.

##### 18. `src/rsvps/seats.ts`, `src/email/outbox.ts` (Create)
*   **Type / Scope**: Domain rules. This is the core of the project.
*   **Proposed Changes**: Three functions, each taking a Kysely `Transaction`:
    *   **`lockEvent(tx, eventId)`:** `selectFrom('events').selectAll().where('id','=',eventId).forUpdate().executeTakeFirst()`. Throws 404 `EVENT_NOT_FOUND`.
    *   **`countConfirmed(tx, eventId)`:** a `count(*)` of rows with `status = 'confirmed'`.
    *   **`promote(tx, event, n)`:**
        *   returns early unless `n > 0`
        *   selects the `n` oldest waitlisted rows, ordered by `queued_at, id`, joined to `users` for email and name
        *   updates them to `confirmed` with `confirmed_at = now()`
        *   calls `enqueuePromotionEmail(tx, …)` from `src/email/outbox.ts` for each one. This item creates that file with a no-op stub, and item 27 fills it in.
        *   returns the promoted RSVP ids

    Every write that changes `rsvps.status` runs after `lockEvent`, in the same transaction. Only `promote` moves rows from waitlisted to confirmed. Every caller must run inside `db.transaction().execute(async (tx) => …)` and must never use `db` directly inside the callback. A second connection inside the transaction would get around the lock.
*   **Why**: Shared by the RSVP, cancel and event-update paths. Keeping it in one file avoids a circular import between `events/` and `rsvps/`.

##### 19. `src/rsvps/schemas.ts`, `src/rsvps/service.ts`, `src/rsvps/routes.ts` (Create), `src/app.ts` (Modify; commits: RSVP, cancel, lists)
*   **Type / Scope**: Feature module.
*   **Proposed Changes**: The service implements the `rsvp` and `cancel` pseudocode from the Technical Plan, plus:
    *   **Place in line:** `queued_at` is set with `clock_timestamp()` after `lockEvent`, so the order of the line is the order of the lock. This is what the Technical Plan's `queued_at = now()` means here. (`now()` is the transaction's start time, so a request that started earlier but got the lock later would jump ahead.)
    *   **Re-activation** of a cancelled row sets `status`, `queued_at`, `cancelled_at = null`, and `confirmed_at = now()` when confirmed, otherwise `null`.
    *   **`waitlistPosition(dbOrTx, rsvpId)`:** one SQL query: the count of waitlisted rows on the same event where `(queued_at, id) < (select queued_at, id from rsvps where id = $1)`, plus 1. The timestamp never passes through a JavaScript `Date`, which would drop microseconds. The RSVP endpoint calls it with `tx` before commit. It's `null` when the RSVP isn't waitlisted.
    *   **`listForEvent`:** paged, with an optional `status` filter. Organizer only.
    *   **`listMine`:** paged, joined to events for the title and `startsAt`. It returns only `confirmed` and `waitlisted` RSVPs.
    *   **Responses:** `RsvpResponse` is `{ id, eventId, status, waitlistPosition, queuedAt, confirmedAt, cancelledAt }`. `listMine` items add `event: { id, title, startsAt }`. Organizer-list items add `user: { id, name }`.
    *   **Status codes:** RSVP returns 201 when it inserts or re-activates a row, and 200 when it returns an existing active one.

    The router mounts `POST /events/:id/rsvps`, `DELETE /events/:id/rsvps/me`, `GET /events/:id/rsvps` and `GET /me/rsvps`. Path ids are parsed with `IdParam`.

##### 20. `src/events/service.ts` (Modify)
*   **Type / Scope**: Feature module.
*   **Proposed Changes**:
    *   `update` now runs in a transaction: `lockEvent`, then 409 `EVENT_STARTED` if `starts_at <= now()`. If the body sets `capacity`, it calls `countConfirmed`, and a new capacity below that count returns 409 `CAPACITY_BELOW_CONFIRMED`. Then it applies the merged fields (see item 12). It calls `promote(tx, event, capacity - confirmed)` only when `capacity` is set and went up.
    *   `getById` adds `confirmedCount`, `waitlistCount` and `seatsLeft = capacity - confirmedCount`, from one grouped count query over `rsvps`. `PATCH` returns the same shape.

##### 21. `tests/rsvps.test.ts` (Create; grows across the Day 2 commits)
*   **Type / Scope**: Integration tests.
*   **Proposed Changes**:
    *   CUJ 1, CUJ 2 and CUJ 3 (the promotion part)
    *   a repeat RSVP returns 200 with the same id (G7)
    *   cancel, then RSVP again while others are waiting: the user goes to the back of the line
    *   promotion order is oldest first, across three waitlisted users
    *   raising capacity by 2 promotes exactly 2
    *   a PATCH that changes only `title` returns 200 and promotes nobody
    *   lowering capacity below confirmed returns 409, and the capacity stays unchanged
    *   `GET /me/rsvps` shows the right `waitlistPosition`
    *   RSVP and cancel after `starts_at` return 409 `EVENT_STARTED`. The test sets `starts_at` to the past directly through `db`, because the API rejects past dates.
    *   cancelling with no RSVP returns 404
    *   the organizer list returns 403 for anyone else
    *   a malformed uuid returns 400

##### 22. `tests/concurrency.test.ts` (Create)
*   **Type / Scope**: Concurrency test (G1).
*   **Proposed Changes**:
    *   Register one organizer and 20 users once, one after another, in `beforeAll`.
    *   Create an event with `capacity: 1`, then fire 20 RSVPs at once with `Promise.all` and supertest.
    *   Assert 1 response with `confirmed` and 19 with `waitlisted`. Also query the database for confirmed rows ≤ capacity.
    *   Repeat the RSVP burst 5 times in a `for` loop, with a new event each time and the same 20 users.
    *   A second case: 10 users waitlisted on a full 1-seat event, then the confirmed user cancels while 5 new users RSVP at the same moment. The database still ends with exactly 1 confirmed, and it's the oldest waitlisted user.
*   **Why**: Without this test, G1 is only a claim. The test must fail if the `.forUpdate()` line is removed. Check that by hand once and say so in the PR description.

##### 23. `postman/event-rsvp.postman_collection.json` (Modify — add the "RSVP & waitlist" folder)
*   **Proposed Changes**: The flow from the Technical Plan's Postman section, step 3. Each step saves what the next step needs, such as the RSVP id for the idempotency check. It also calls `GET /events/:id/rsvps` as the organizer (200) and as attendee A (403).

#### Day 3 — Email integration, docs, polish

##### 24. `src/db/migrations/004_email_outbox.ts` (Create), `src/db/types.ts`, `tests/helpers.ts` (Modify)
*   **Type / Scope**: Migration.
*   **Proposed Changes**: The `email_outbox` table with the status check and the index `(status, next_attempt_at)`. `resetDb` adds `email_outbox`.

##### 25. `src/email/sender.ts`, `src/email/consoleSender.ts` (Create)
*   **Type / Scope**: Interface and implementation.
*   **Proposed Changes**:
    *   **`sender.ts`:** `interface EmailSender { send(msg: { to; subject; text; idempotencyKey }): Promise<{ providerId?: string }> }`, plus `class EmailSendError extends Error { status?: number; retryable: boolean }`.
    *   **`consoleSender.ts`:** exports `consoleSender`, an object (the Technical Plan's `ConsoleSender`) that logs the message as one JSON line and returns `{}`.

##### 26. `src/email/resendSender.ts` (Create)
*   **Type / Scope**: Outside API client.
*   **Proposed Changes**:
    *   `createResendSender({ apiKey, from, fetchFn = fetch })`.
    *   The request: `POST https://api.resend.com/emails` with headers `Authorization: Bearer <key>`, `Content-Type: application/json` and `Idempotency-Key: <idempotencyKey>`. The body is `{ from, to: [to], subject, text }`. The `fetch` call passes `signal: AbortSignal.timeout(5000)`.
    *   A 2xx response returns `{ providerId: body.id }`.
    *   Any other status throws `EmailSendError(status, first 500 chars of the body, retryable = status === 429 || status >= 500)`.
    *   A network error or `TimeoutError`/`AbortError` throws with `retryable: true` and no status.
    *   `fetchFn` is a parameter so tests can pass in a fake.

##### 27. `src/email/outbox.ts` (Modify)
*   **Type / Scope**: Outbox and worker.
*   **Proposed Changes**:
    *   **`enqueuePromotionEmail(tx, { rsvpId, toEmail, name, eventTitle, startsAt })`:** replaces the item 18 stub. It inserts a `pending` row. The subject is "You're in: <title>". The body is plain text with the event time in UTC.
    *   **`runOutboxTick(db, sender, now = new Date())`:** the Technical Plan's worker tick, implemented as one transaction. On failure the backoff sets `next_attempt_at` to now + 1 min after the 1st attempt and now + 5 min after the 2nd. The 3rd failure, or any failure with `retryable: false`, marks the row `failed`. It returns `{ sent, retried, failed }`.
        *   It uses its `now` argument everywhere, never SQL `now()`: in the `next_attempt_at <= now` filter, the new `next_attempt_at`, and `sent_at`. That is what lets the tests move time forward.
        *   `attempts` goes up on every send, the successful one included. `last_error` is `<status, or "network" or "timeout">: <first 500 characters of the body or error message>`.
    *   **`startOutboxWorker(db, sender, intervalMs)`:** uses `setInterval`, skips a tick if the previous one is still running (an in-memory flag), catches and logs tick errors so a bad tick doesn't stop the timer, and returns `stop()`.

##### 28. `src/server.ts` (Modify)
*   **Proposed Changes**: Pick `createResendSender` if `EMAIL_API_KEY` is set, otherwise `consoleSender`, and log which one is used at startup. Start the worker after `listen`. Call `stop()` on shutdown before `db.destroy()`.

##### 29. `tests/outbox.test.ts`, `tests/resendSender.test.ts` (Create)
*   **Type / Scope**: Unit and integration tests (G3).
*   **Proposed Changes**:
    *   **Outbox, using a fake sender that follows a per-call script:**
        *   success → `sent`, with `sent_at` set and `idempotencyKey === row.id`
        *   503 three times → `pending` after attempt 1 (`next_attempt_at` +1 min), `pending` after attempt 2 (+5 min), `failed` after attempt 3. Ticks pass `now` forward instead of waiting.
        *   400 → `failed` after one attempt
        *   a timeout error → retried
        *   CUJ 5: a cancel that causes a promotion leaves the RSVP `confirmed` even when the sender always fails
    *   **Resend client, using a fake `fetchFn`:**
        *   checks the URL, method, all three headers and the JSON body
        *   429 → retryable
        *   500 → retryable
        *   422 → not retryable
        *   a thrown `TimeoutError` → retryable

##### 30. `src/openapi.ts` (Create), `src/app.ts` (Modify)
*   **Type / Scope**: API documentation (G5).
*   **Proposed Changes**: An `OpenAPIRegistry` that registers:
    *   a `bearerAuth` security scheme
    *   the `ErrorResponse` schema
    *   every route from the Endpoints table, with its request schema, response schemas and error status codes

    `buildOpenApiDocument()` uses `OpenApiGeneratorV31` and returns the document. `app.ts` serves `GET /openapi.json` and `app.use('/docs', swaggerUi.serve, swaggerUi.setup(doc))`.

##### 31. `.github/workflows/ci.yml` (Modify — add the `postman` job)
*   **Proposed Changes**: Runs setup-node 22 and `npm ci`, so the pinned `newman` dev dependency is used. Then it runs `docker compose up -d --build --wait`, then `npm run postman -- --reporters cli,junit --reporter-junit-export newman/results.xml`. It uploads `newman/results.xml` with `actions/upload-artifact`, and runs `docker compose logs api` if the job fails. It needs `check` to pass first.

##### 32. `postman/event-rsvp.postman_collection.json` (Modify — add the "Errors" folder)
*   **Proposed Changes**: The step 4 checks from the Technical Plan. A shared test snippet at the collection level checks that every 4xx body matches `{ error: { code, message } }`. The folder also calls `GET /openapi.json` and checks the `openapi` field.

##### 33. `README.md` (Modify)
*   **Type / Scope**: Documentation.
*   **Proposed Changes**:
    *   what it is and why it isn't CRUD (the three problems)
    *   a CI badge
    *   quick start: `docker compose up`, then open `/docs`
    *   how to run the Postman collection, both in the app and with `npm run postman`
    *   how to send real emails (a Resend key, sent to your own address)
    *   the endpoint table
    *   a "Design decisions" section with three short paragraphs: locking, outbox, idempotency. Link to `docs/designs/event-rsvp-api.md`.
    *   how to run the tests

### Verification Plan

*   **Build**: `npm run build` and `npm run typecheck`. No errors.
*   **Lint**: `npm run lint`. No errors.
*   **Unit and integration tests**: `docker compose up -d db`, then `npm test`. All pass, including the 5-loop concurrency test.
*   **The concurrency test fails without the lock**: temporarily delete `.forUpdate()` in `lockEvent`, run `npx vitest run tests/concurrency.test.ts`, and confirm it fails. Then restore the line. This is checked by hand once, not in CI.
*   **Postman**: `docker compose up -d --build --wait`, then `npm run postman`. All assertions pass on a fresh database and on a second run against the same database, since `runId` makes the emails unique.
*   **Docs**: open `http://localhost:3000/docs`. Every endpoint is listed with request and response schemas, and "Try it out" works with a pasted token.
*   **Real email**: put a Resend key and `EMAIL_FROM=onboarding@resend.dev` in `.env` and restart. In `/docs`, register an organizer, attendee A, and attendee B with your Resend account email. Create a 1-seat event, RSVP as A, then as B, then cancel as A. Pass: within one `OUTBOX_POLL_MS` tick the outbox row is `sent` (`docker compose exec db psql -U postgres rsvp -c 'select status from email_outbox'`), and the email reaches the inbox.
*   **CI**: all three jobs pass on `main`, and the Newman JUnit artifact is attached.
*   **Test coverage**: no percentage target. Each goal has a named check: G1 in `concurrency.test.ts`, G2 and G7 in `rsvps.test.ts`, G3 in `outbox.test.ts`, G4 in the Newman CI job, and G5 and G6 in the **Docs** and **Postman** checks above. Test titles name the goal, for example `G1: …`.

--------------------------------------------------------------------------------

*Drafted with EGM*
