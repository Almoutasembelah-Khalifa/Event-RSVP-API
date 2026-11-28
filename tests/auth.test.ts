import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inDays, makeApp, registerUser, resetDb, TEST_JWT_SECRET, uniqueEmail } from './helpers.js';

const { app, db } = makeApp();
beforeAll(() => resetDb(db));
afterAll(() => db.destroy());

const expectError = (res: request.Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.body).toEqual({
    error: { code, message: expect.any(String), details: expect.any(Array) },
  });
};

describe('POST /auth/register', () => {
  it('creates a user and returns a token without the password hash', async () => {
    const email = uniqueEmail();
    const res = await request(app)
      .post('/auth/register')
      .send({ email: email.toUpperCase(), password: 'password123', name: 'Ada' });
    expect(res.status).toBe(201);
    expect(res.body.user).toEqual({
      id: expect.any(String),
      email,
      name: 'Ada',
      createdAt: expect.any(String),
    });
    expect(res.body.token).toEqual(expect.any(String));
    expect(JSON.stringify(res.body)).not.toMatch(/password/i);
  });

  it('rejects a duplicate email, ignoring case, with 409 EMAIL_TAKEN', async () => {
    const { user } = await registerUser(app);
    const res = await request(app)
      .post('/auth/register')
      .send({ email: user.email.toUpperCase(), password: 'password123', name: 'Dup' });
    expectError(res, 409, 'EMAIL_TAKEN');
  });

  it('returns 400 VALIDATION_ERROR with details for a bad body', async () => {
    const res = await request(app)
      .post('/auth/register')
      .send({ email: 'nope', password: 'short', name: '' });
    expectError(res, 400, 'VALIDATION_ERROR');
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual([
      'email',
      'name',
      'password',
    ]);
  });

  it('rejects a NUL character with 400 instead of a database error', async () => {
    const res = await request(app)
      .post('/auth/register')
      .send({ email: uniqueEmail(), password: 'password123', name: 'a\u0000b' });
    expectError(res, 400, 'VALIDATION_ERROR');
    expect(res.body.error.details[0].path).toBe('name');
  });

  it('returns 400 INVALID_JSON for malformed JSON', async () => {
    const res = await request(app)
      .post('/auth/register')
      .set('Content-Type', 'application/json')
      .send('{"email":');
    expectError(res, 400, 'INVALID_JSON');
  });
});

describe('POST /auth/login', () => {
  it('returns a token for the right password', async () => {
    const { user } = await registerUser(app);
    const res = await request(app)
      .post('/auth/login')
      .send({ email: user.email, password: 'password123' });
    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
  });

  it('returns the same 401 for a wrong password and an unknown email', async () => {
    const { user } = await registerUser(app);
    const wrong = await request(app)
      .post('/auth/login')
      .send({ email: user.email, password: 'wrong-password' });
    const unknown = await request(app)
      .post('/auth/login')
      .send({ email: uniqueEmail(), password: 'password123' });
    expectError(wrong, 401, 'INVALID_CREDENTIALS');
    expectError(unknown, 401, 'INVALID_CREDENTIALS');
  });
});

describe('GET /me', () => {
  it('returns the signed-in user', async () => {
    const { token, user } = await registerUser(app);
    const res = await request(app).get('/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(user.id);
  });

  it('returns 401 for a missing, bad or expired token', async () => {
    const { user } = await registerUser(app);
    const expired = jwt.sign({ sub: user.id, email: user.email }, TEST_JWT_SECRET, {
      expiresIn: -1,
    });
    expectError(await request(app).get('/me'), 401, 'UNAUTHENTICATED');
    expectError(
      await request(app).get('/me').set('Authorization', 'Bearer not-a-jwt'),
      401,
      'UNAUTHENTICATED',
    );
    expectError(
      await request(app).get('/me').set('Authorization', `Bearer ${expired}`),
      401,
      'UNAUTHENTICATED',
    );
  });
});

it('returns 401 when the token belongs to a user that no longer exists', async () => {
  const { token } = await registerUser(app);
  await resetDb(db);
  const res = await request(app)
    .post('/events')
    .set('Authorization', `Bearer ${token}`)
    .send({ title: 'x', startsAt: inDays(7), endsAt: inDays(8), capacity: 1 });
  expectError(res, 401, 'UNAUTHENTICATED');
});

describe('rate limiting', () => {
  it('returns 429 RATE_LIMITED on the 21st auth request', async () => {
    const limited = makeApp({ authRateLimit: true });
    try {
      for (let i = 0; i < 20; i++) {
        const res = await request(limited.app)
          .post('/auth/login')
          .send({ email: 'nobody@example.com', password: 'x' });
        expect(res.status).toBe(401);
      }
      const res = await request(limited.app)
        .post('/auth/login')
        .send({ email: 'nobody@example.com', password: 'x' });
      expectError(res, 429, 'RATE_LIMITED');
    } finally {
      await limited.db.destroy();
    }
  });
});

it('returns 404 ROUTE_NOT_FOUND for an unknown route', async () => {
  expectError(await request(app).get('/nope'), 404, 'ROUTE_NOT_FOUND');
});

it('returns 400 BAD_REQUEST for a badly encoded path', async () => {
  expectError(await request(app).get('/events/%zz'), 400, 'BAD_REQUEST');
});
