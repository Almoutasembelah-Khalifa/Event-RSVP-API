import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

// Import `z` from here, never from 'zod', so `.openapi()` is available on every schema.
extendZodWithOpenApi(z);

export { z };

// PostgreSQL text columns reject NUL (error 22021), so refuse it here instead of returning 500.
export const text = () =>
  z.string().refine((s) => !s.includes('\u0000'), 'Must not contain NUL characters');

export const IdParam = z.object({ id: z.uuid() });

export const PageFields = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
};
