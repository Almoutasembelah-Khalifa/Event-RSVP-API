# Day 3 attack review

**Summary:** 0 🔴 Blocker, 1 🟡 Major, 4 🟢 Nit.

Scope: the uncommitted Day 3 working tree (outbox, Resend client, worker and shutdown, OpenAPI and `/docs`, the CI `postman` job, the Errors folder, README, and the three new test files). Day 1–2 findings from `implementation_attack_review.md` are not repeated.

Baseline: `npm test` (60/60), `npm run lint`, `npm run typecheck`, `npm run build` and `npx prettier --check .` all pass.

## Findings

### 1. 🟡 Major: one row whose update fails wedges the batch, re-sends the rows before it on every tick, and never reaches `failed`
- **Where:** `src/email/outbox.ts:44` (the whole batch is one transaction) and `:83` (`last_error` holds raw provider text).
- **What is wrong:** All 10 rows share one transaction. If the `UPDATE` for any row throws, the whole transaction rolls back. That includes the `sent` updates for rows whose emails already went out. The failing row's `attempts` never goes up, so it never reaches 3 and never becomes `failed`. The same rows get picked again 5 s later, and it repeats forever. `last_error` is built from the provider's response body (`err.message`), which is untrusted input. PostgreSQL `text` rejects NUL (`22021`), so a NUL byte in an error body is enough to trigger this.
- **Failure scenario:** Two pending rows, R1 then R2. The provider accepts R1, then answers R2 with a 422 whose body contains `\u0000`. Every tick sends R1 again and fails on R2's update. Both rows stay `pending` with `attempts: 0`. Each re-send of R1 uses the same `Idempotency-Key`, so Resend drops it, but only while Resend still keeps that key (24 hours, per Resend's docs). After that, R1's recipient gets a duplicate every 5 s. The 3-attempt cap in G3 never applies.
- **PROVED:** `scratchpad/probe.mts` case 3, on `rsvp_test`. 4 ticks: each threw `22021`, the sender was called 8 times, and both rows stayed `pending` with 0 attempts.
- **Smallest fix:** Strip NUL on line 83: `err.message.replaceAll('\u0000', '').slice(0, 500)`. That removes the only input-driven trigger I found. The structural fix is a savepoint per row (`tx.savepoint()`), or committing each row's update separately, so one bad row can't roll back the others.

### 2. 🟢 Nit: the "you're confirmed" email still goes out after the promoted person cancels
- **Where:** `src/email/outbox.ts:45-55` (the tick never checks `rsvps.status`).
- **What is wrong:** The worker sends every pending row without checking that the RSVP is still `confirmed`. The spec doesn't ask for that check, but the email then says something false. While the provider is down the gap is minutes, not seconds: retries run at +1 and +5 minutes.
- **Failure scenario:** A cancels and B is promoted, so a row is queued. B cancels before the next tick. The tick still sends B "A seat opened up, and your RSVP … is now confirmed."
- **PROVED:** `probe.mts` case 1. B's RSVP was `cancelled`, and the tick still called the sender with `You're in: Test event` for B.
- **Smallest fix:** In the select, `innerJoin('rsvps', 'rsvps.id', 'email_outbox.rsvp_id')` and mark rows whose RSVP isn't `confirmed` as `failed` with `last_error = 'skipped: rsvp no longer confirmed'`. Or accept the gap and say so in the spec's outbox section.

### 3. 🟢 Nit: the Postman collection fails from the 6th run in 15 minutes, despite "can be repeated"
- **Where:** `README.md:68`; the cause is the auth limiter, `src/auth/routes.ts:21-23` (20 requests per 15 min per IP).
- **What is wrong:** Each run makes 4 auth calls (3 registers and 1 login). Runs 1–5 pass. From run 6 onward, register and login return 429, and 32+ assertions fail with an error that points at the API, not at the limiter. The spec's "second run" check passes, but the README's open-ended "can be repeated" doesn't hold. CI runs once on a fresh stack, so CI is not affected.
- **PROVED:** `npm run postman` against `localhost:3000`. Runs 1–2 passed (76/76). After those 8 auth calls plus 6 from my OpenAPI probe, runs 3–4 failed: `[429 Too Many Requests]` and `expected response to have status code 201 but got 429`. **Side effect:** the running dev API keeps rate-limiting auth from localhost until about 15 minutes after those runs, or until the API restarts.
- **Smallest fix:** Add one README line: "Auth is rate-limited to 20 requests per 15 minutes, so about 5 runs per window; restart the API to reset it." Or make the limit configurable with an env var.

### 4. 🟢 Nit: the README says "retries … up to 3 times", but the code makes 3 attempts (2 retries)
- **Where:** `README.md:97`
- **What is wrong:** The same sentence lists only two delays ("after 1 minute, then 5 minutes"). The code (`MAX_ATTEMPTS = 3`) and the spec's retry rules give 3 attempts in total. The README also leaves out that any other 4xx fails at once.
- **PROVED:** by reading the code. The `503 three times` test in `tests/outbox.test.ts:81-108` shows `failed` at `attempts: 3`.
- **Smallest fix:** "…tries up to 3 times in total (retrying after 1 minute, then 5 minutes); other 4xx responses fail at once."

### 5. 🟢 Nit: several Day 3 tests prove less than their names claim
- **Where and what:**
  - `tests/openapi.test.ts:8` "documents every endpoint" only compares the list of method/path pairs. A wrong response schema, a missing status code or a wrong field name would still pass. (I checked these by hand; see below.)
  - `tests/resendSender.test.ts:29` "…and a timeout" only checks that `init.signal` is an `AbortSignal`. Changing `5000` to any other value still passes. The timeout test at `:62` throws synchronously from the fake `fetch`, so it never runs a real abort.
  - `tests/outbox.test.ts:117` builds the timeout `EmailSendError` by hand, so no test connects what `resendSender` actually throws to the `timeout` label in `errorLabel`. (I checked that link with a real hung socket; it holds.)
  - Nothing tests `startOutboxWorker` (skipping a tick while one runs, surviving a failed tick, `stop()` waiting for the tick) or two overlapping ticks (`SKIP LOCKED`). Deleting `.skipLocked()` or the `??=` guard breaks no test. I found this by grep and reading.
  - `tests/outbox.test.ts:126` (CUJ 5) can't fail: the promotion commits before the tick runs, and the tick never writes `rsvps`.
- **PROVED:** by reading the tests. The behaviours themselves are correct; see "Checked and held up".
- **Smallest fix:** Add one test that runs two `runOutboxTick` calls at once with a slow fake sender and asserts one send per row (`probe.mts` case 2 is a ready-made version). Add one `startOutboxWorker` test that checks `stop()` waits for a tick in progress (case 4).

## Checked and held up

- **Backoff and caps:** +1 min after attempt 1, +5 min after attempt 2, `failed` after attempt 3. A non-retryable error fails on any attempt. `attempts` counts the successful send. `last_error` is `<status|timeout|network>: <≤500 chars>`.
- **Overlapping ticks:** two concurrent `runOutboxTick` calls on 3 due rows gave `{sent:3}` and `{sent:0}`, with exactly 3 sender calls (`probe.mts` case 2).
- **Worker stop:** `stop()` waited for a 500 ms send in progress, and the row ended up `sent` (case 4).
- **DB failure after a successful send:** the whole tick rolls back and the email is re-sent with the same `Idempotency-Key`. That is the at-least-once behaviour the spec accepts. (Finding 1 covers the case where the failure repeats every tick.)
- **Resend client with a real socket** (`scratchpad/hang.mts`): no response headers → `TimeoutError` after 5.0 s, retryable, labelled `timeout`. A 200 whose body hangs → resolves after 5 s with `providerId: undefined` and is marked sent, which is right for a 2xx. A 503 whose body hangs → retryable with status 503 after 5 s. Connection refused → retryable, labelled `network`. The API key doesn't appear in any error message or in `last_error`.
- **Status classification:** 429 and ≥500 are retryable; every other non-2xx is not. A non-`EmailSendError` thrown by a sender is wrapped as retryable.
- **Promotion → outbox:** `promote()` in `src/rsvps/seats.ts` is the only place a waitlisted RSVP becomes confirmed. It enqueues one row per promoted RSVP on the same `tx`, under the event lock, for both the cancel path and the capacity-raise path.
- **Clock:** the host's JS clock and the DB's `clock_timestamp()` agreed within 0.2 s. The API and the DB run in the same Docker VM, so `now()` and `new Date()` can't drift apart in the Compose setup.
- **Config / G6:** with an empty `EMAIL_API_KEY=` and `EMAIL_FROM=`, the app starts with the console sender. `EMAIL_API_KEY` set without `EMAIL_FROM` exits with `EMAIL_FROM is required when EMAIL_API_KEY is set`. Compose works with no `.env` (`env_file` is optional and `JWT_SECRET` has a default).
- **Shutdown:** SIGTERM with an idle keep-alive client open still exited at once with code 0 (Node 22 closes idle sockets). With `exec`, `node` replaces `sh` and receives the signal itself.
- **OpenAPI vs the real API:** I validated 28 real responses from `localhost:3000` against `/openapi.json` with ajv: every status code was documented and every body matched. The responses covered register, duplicate register, login, bad login, `/me` with and without a token, create, bad create, list, bad paging, get, bad id, unknown id, PATCH 403 and 200, RSVP 201/200/waitlisted, list RSVPs as 200/400/403, capacity-0 400, cancel 200/404, `/me/rsvps` and `/health`. Nullable fields (`description`, `location`, `waitlistPosition`, `confirmedAt`, `cancelledAt`) and query params (`from`, `to`, `page`, `pageSize`, `status`) match. `/docs` redirects to `/docs/`, the page loads, and its init script embeds the document.
- **CI `postman` job:** `npm run postman -- --reporters cli,junit --reporter-junit-export <dir>/results.xml` creates the missing directory and the file. `newman/` is in `.gitignore`, `.dockerignore` and `.prettierignore`. The Compose healthchecks make `--wait` meaningful. The job needs `check`.
- **Postman collection:** passes 76/76 on two back-to-back runs against the same database. The collection-level test runs on every request, and its 4xx branch checks `error.code`, `message` and `details` on every 4xx, including the Errors folder and the 403/400 steps.
- **Migration 004:** columns, defaults, the status check and the index match the data model. `resetDb` truncates `email_outbox`. No code path deletes RSVPs, so `ON DELETE RESTRICT` can't get in the way.

Probe scripts are in `/private/tmp/claude-501/-Users-almotasem-Development-github-projects-Event-RSVP-API/8db93896-cb53-4265-84a7-60e592dde0de/scratchpad/` (`probe.mts`, `hang.mts`, `oacheck.mjs`).
