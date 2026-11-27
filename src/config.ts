import { z } from 'zod';

// Empty strings (e.g. `EMAIL_API_KEY=` copied from .env.example) count as unset.
const optional = z.preprocess((v) => (v === '' ? undefined : v), z.string().optional());

const ConfigSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    JWT_SECRET: z.string().min(32),
    PORT: z.coerce.number().int().positive().default(3000),
    EMAIL_API_KEY: optional,
    EMAIL_FROM: optional,
    OUTBOX_POLL_MS: z.coerce.number().int().positive().default(5000),
  })
  .refine((c) => !c.EMAIL_API_KEY || c.EMAIL_FROM, {
    message: 'EMAIL_FROM is required when EMAIL_API_KEY is set',
    path: ['EMAIL_FROM'],
  });

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = ConfigSchema.safeParse(env);
  if (!result.success) {
    console.error('Invalid configuration:');
    for (const issue of result.error.issues) {
      console.error(`  ${issue.path.join('.')}: ${issue.message}`);
    }
    process.exit(1);
  }
  return result.data;
}
