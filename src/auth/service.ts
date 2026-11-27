import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import type { Kysely } from 'kysely';
import type { Database, User } from '../db/types.js';
import { AppError, conflict, unauthenticated } from '../errors.js';
import type { z } from '../zod.js';
import type { LoginBody, RegisterBody } from './schemas.js';

export async function register(db: Kysely<Database>, input: z.infer<typeof RegisterBody>) {
  const password_hash = await argon2.hash(input.password);
  try {
    return await db
      .insertInto('users')
      .values({ email: input.email, password_hash, name: input.name })
      .returningAll()
      .executeTakeFirstOrThrow();
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      throw conflict('EMAIL_TAKEN', 'An account with this email already exists.');
    }
    throw err;
  }
}

export async function login(db: Kysely<Database>, input: z.infer<typeof LoginBody>) {
  const user = await db
    .selectFrom('users')
    .selectAll()
    .where('email', '=', input.email)
    .executeTakeFirst();
  // Same error for "no user" and "wrong password", so emails can't be probed.
  if (!user || !(await argon2.verify(user.password_hash, input.password))) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
  }
  return user;
}

export async function getUser(db: Kysely<Database>, id: string) {
  const user = await db
    .selectFrom('users')
    .select(['id', 'email', 'name', 'created_at'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (!user) throw unauthenticated();
  return user;
}

export const signToken = (user: Pick<User, 'id' | 'email'>, secret: string) =>
  jwt.sign({ sub: user.id, email: user.email }, secret, { algorithm: 'HS256', expiresIn: '1h' });
