# Implementation attack review (Days 1–2)

**Summary:** 0 🔴 Blocker, 2 🟡 Major, 5 🟢 Nit. The seat-limit and waitlist core held up under every concurrency attack I ran. Every finding is at the edges: input that reaches PostgreSQL or the router and comes back as 500, and tests that are weaker than their names say.

Baseline: `npm test` (42 passed), `npm run lint`, `npm run typecheck` and the Newman run against `localhost:3000` (58 assertions) are all clean.

## Findings

### 1. 🟡 Major: malformed percent-encoding in a path returns 500 `INTERNAL`
- **Where:** `src/middleware/errorHandler.ts:29-38`
- **What is wrong:** When Express 5's router can't decode a path parameter, it throws an error with `status: 400` and no `type`. The handler only maps 4xx errors that also have a string `type` (the body-parser kind), so this error falls through to 500. It is also logged with `console.error`. Anyone can trigger it without a token, and every request writes a stack trace to the log.
- **Failure scenario:** `GET /events/%zz` returns `500 {"error":{"code":"INTERNAL",...}}` instead of a 400. The same happens on every `/:id` route.
- **Proved:** `curl -s localhost:3000/events/%zz` gave `500`.
- **Smallest fix:** Map any error with a numeric 4xx `status` to that status. Keep the `INVALID_JSON` and `PAYLOAD_TOO_LARGE` special cases, and give everything else `BAD_REQUEST`. In practice, drop `typeof type === 'string' &&` from the condition on line 30.

### 2. 🟡 Major: a NUL character in any text field returns 500
- **Where:** `src/auth/schemas.ts:7` (`name`), `src/events/schemas.ts:7-9` (`title`, `description`, `location`)
- **What is wrong:** zod accepts `\u0000`, but PostgreSQL `text` rejects it (error `22021`, "invalid byte sequence"). That error reaches the handler as an unknown error. This is missing validation at a trust boundary, and `POST /auth/register` lets anyone trigger it without a token.
- **Failure scenario:** `POST /auth/register {"name":"a\u0000b",...}` returns 500 `INTERNAL`. So does `POST /events {"title":"a\u0000b",...}`. The spec says this should be a 400 `VALIDATION_ERROR` with `details`.
- **Proved:** with curl against `localhost:3000`, both requests returned 500.
- **Smallest fix:** Add a shared string helper in `src/zod.ts`, such as `z.string().refine(s => !s.includes('\0'), 'must not contain NUL')`, and use it for `name`, `title`, `description` and `location`. This keeps the field names in `details`.

### 3. 🟢 Nit: a valid token for a user that no longer exists gives 500 on writes
- **Where:** `src/middleware/auth.ts:15` trusts `sub` without checking it. The 500 comes from the inserts in `src/events/service.ts:13` and `src/rsvps/service.ts:55`.
- **What is wrong:** A token stays valid for 1 hour, even after its user row is gone (for example after `docker compose down -v`, or a Postman environment that kept an old token). An insert then fails the foreign-key check (`23503`), which returns 500. `GET /me` handles the same token correctly with 401, so the API is inconsistent.
- **Failure scenario:** A token signed for a random uuid gives `POST /events` → 500 and `POST /events/:id/rsvps` → 500.
- **Proved:** with a probe script (supertest against `createApp` on `rsvp_test`). Both calls returned 500 `INTERNAL`, and the log showed `rsvps_user_id_fkey`.
- **Smallest fix:** In `errorHandler`, map PostgreSQL error `23503` on `organizer_id`/`user_id` to 401 `UNAUTHENTICATED`. The other option is a user-exists lookup in `requireAuth`, which costs one query per request.

### 4. 🟢 Nit: the G2 "cancel racing 5 new RSVPs" test passes without the lock
- **Where:** `tests/concurrency.test.ts:43-64`
- **What is wrong:** The test's name says it checks the race, but it can't fail when the race protection is removed. The cancel commits the cancellation and the promotion in one transaction. Without the lock, a racing RSVP still sees one confirmed row in every snapshot, so the result comes out the same. The G1 test is the only one that detects a missing lock.
- **Proved:** In a scratchpad copy of the code with `.forUpdate()` deleted from `lockEvent`, the G1 test failed on all 7 runs (10 confirmed instead of 1). The G2 race test passed on all 7.
- **Smallest fix:** Make the test race something that does need the lock. Two examples: two confirmed holders on a 2-seat event cancelling at once while new users RSVP, or a capacity raise racing new RSVPs. Then check the confirmed count and which users hold the seats.

### 5. 🟢 Nit: `seatsLeft` mixes two snapshots and can come back negative
- **Where:** `src/events/routes.ts:30-31` (GET) and `:36-37` (PATCH), plus `getSeatCounts` in `src/events/service.ts:52`
- **What is wrong:** The event row (and its `capacity`) is read in one statement, and the counts are read in a later one, outside any transaction.
- **Failure scenario:** An event has capacity 1, 1 confirmed and 5 waitlisted. `GET /events/:id` reads the event row (capacity 1). Before it reads the counts, a `PATCH capacity: 6` commits and promotes 5 people. The GET then counts 6 confirmed and returns `seatsLeft: -5`. The PATCH response has the same issue, because its counts are read after its own commit.
- **Status:** PLAUSIBLE. I traced the code path but didn't reproduce it, because the window is narrow.
- **Smallest fix:** Get the counts in the same query as the event row, using two `count(*) filter (...)` subselects, or run both reads in one `repeatable read` transaction.

### 6. 🟢 Nit: login timing shows whether an email is registered
- **Where:** `src/auth/service.ts:32`
- **What is wrong:** If the email is unknown, `argon2.verify` never runs, so the response comes back about 40× faster. The comment on line 31 claims emails can't be probed, but they can. The impact is low, because `POST /auth/register` already returns 409 `EMAIL_TAKEN` as the spec requires.
- **Proved:** Over 10 logins each, the average was 0.5 ms for an unknown email and 19.8 ms for a known email with a wrong password.
- **Smallest fix:** Verify against a fixed dummy hash when the user is missing. Or, since register discloses emails anyway, just correct the comment.

### 7. 🟢 Nit: no test for G7 under concurrency
- **Where:** `tests/rsvps.test.ts:53-61` (sequential only)
- **What is wrong:** G7 is only tested with two RSVPs in a row. Nothing tests the same user sending RSVPs at the same moment, and that's the case the lock plus the unique constraint protect.
- **Proved that the code is right:** 15 simultaneous RSVPs from one user gave one 201, fourteen 200s and one distinct id.
- **Smallest fix:** Add that burst as a test in `concurrency.test.ts`.

## Checked and held up

- **G1:** 20 users RSVPing at once (the existing test). On top of that, 5 rounds of 25 RSVPs, 5 cancels and 4 capacity PATCHes (5/4/8/6) all at once on one event. Every round ended with `confirmed <= capacity`, no waitlisted users while seats were free, no 5xx and no deadlocks.
- **Lock coverage:** Every write that changes `rsvps.status` (rsvp, cancel, update and promote) calls `lockEvent` on `tx` first, and no callback uses `db` inside its transaction. All paths lock the event before touching any rsvps row, so the lock order is the same everywhere and they can't deadlock. READ COMMITTED takes a new snapshot for each statement after the lock, so `countConfirmed` sees the previous lock holder's commit.
- **Waitlist order:** `promote` orders by `(queued_at, id)`, and `waitlistPosition` compares the same tuple in SQL, so microseconds survive. `queued_at` uses `clock_timestamp()` after the lock. A re-RSVP after a cancel resets `queued_at` and `cancelled_at`. The G1 positions come out as a gapless 1..19.
- **Capacity rules:** A lower capacity that is still at or above the confirmed count is allowed. A capacity below it returns 409, and nothing changes. A raise promotes `new - confirmed` people, and only when capacity went up. A title-only PATCH promotes nobody. Capacity 0 returns 400.
- **Started events:** RSVP, cancel and PATCH each return 409 `EVENT_STARTED`. The forbidden check comes before the started check.
- **Auth:** `algorithms: ['HS256']` is pinned, so `alg: none` and RS/HS confusion are rejected. Expired and bad tokens return 401. The organizer-only routes (PATCH and the RSVP list) check `organizer_id`. Password hashes never appear in a response. The organizer list shows names, not emails.
- **Input edges:** `page=9007199254740991` returns 200 with an empty list. `pageSize=101`, `page=0`, an empty `page=`, repeated query keys and Feb-30 dates all return 400. Body-parser errors keep the error format. Unknown body keys are stripped.
- **Postman:** the full collection passes against the running API.

Not checked: clock skew between Node and PostgreSQL (`assertNotStarted` uses the Node clock), and behaviour behind a reverse proxy (`trust proxy` isn't set for the rate limiter).
