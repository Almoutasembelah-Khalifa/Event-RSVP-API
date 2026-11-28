import type { User } from '../db/types.js';
import { text, z } from '../zod.js';

export const RegisterBody = z.object({
  email: z.email().toLowerCase(),
  password: z.string().min(8).max(72),
  name: text().trim().min(1).max(100),
});

export const LoginBody = z.object({
  email: z.email().toLowerCase(),
  password: z.string().min(1),
});

export const toUserResponse = (u: Pick<User, 'id' | 'email' | 'name' | 'created_at'>) => ({
  id: u.id,
  email: u.email,
  name: u.name,
  createdAt: u.created_at.toISOString(),
});
