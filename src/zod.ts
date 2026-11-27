import { extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

// Import `z` from here, never from 'zod', so `.openapi()` is available on every schema.
extendZodWithOpenApi(z);

export { z };

export const IdParam = z.object({ id: z.uuid() });
