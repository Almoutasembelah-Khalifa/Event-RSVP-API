import { EmailSendError, type EmailSender } from './sender.js';

// Plain fetch, no SDK: the retry rules need the raw status codes and timeouts.
export function createResendSender({
  apiKey,
  from,
  fetchFn = fetch,
}: {
  apiKey: string;
  from: string;
  fetchFn?: typeof fetch;
}): EmailSender {
  return {
    async send({ to, subject, text, idempotencyKey }) {
      try {
        const res = await fetchFn('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify({ from, to: [to], subject, text }),
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as { id?: string };
          return { providerId: body.id };
        }
        const body = await res.text().catch(() => '');
        throw new EmailSendError(body.slice(0, 500), {
          status: res.status,
          retryable: res.status === 429 || res.status >= 500,
        });
      } catch (err) {
        if (err instanceof EmailSendError) throw err;
        // Network errors and timeouts (TimeoutError / AbortError) are worth retrying.
        throw new EmailSendError(err instanceof Error ? err.message : String(err), {
          retryable: true,
          cause: err,
        });
      }
    },
  };
}
