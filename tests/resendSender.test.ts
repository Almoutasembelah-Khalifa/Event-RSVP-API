import { describe, expect, it } from 'vitest';
import { createResendSender } from '../src/email/resendSender.js';
import { EmailSendError } from '../src/email/sender.js';

const msg = { to: 'b@example.com', subject: 'Hi', text: 'Body', idempotencyKey: 'key-123' };

function senderReturning(respond: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  }) as typeof fetch;
  return {
    sender: createResendSender({ apiKey: 're_test', from: 'me@example.com', fetchFn }),
    calls,
  };
}

const sendError = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(EmailSendError);
  return err as EmailSendError;
};

describe('Resend client', () => {
  it('posts the email with auth, JSON and idempotency headers and a timeout', async () => {
    const { sender, calls } = senderReturning(() => Response.json({ id: 'em_1' }));
    expect(await sender.send(msg)).toEqual({ providerId: 'em_1' });

    const [{ url, init }] = calls;
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      Authorization: 'Bearer re_test',
      'Content-Type': 'application/json',
      'Idempotency-Key': 'key-123',
    });
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'me@example.com',
      to: ['b@example.com'],
      subject: 'Hi',
      text: 'Body',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    [429, true],
    [500, true],
    [422, false],
  ])('status %i -> retryable %s, with the body in the message', async (status, retryable) => {
    const { sender } = senderReturning(() => new Response('x'.repeat(600), { status }));
    const err = await sendError(sender.send(msg));
    expect(err.status).toBe(status);
    expect(err.retryable).toBe(retryable);
    expect(err.message).toHaveLength(500);
  });

  it('a timeout is retryable and keeps the cause', async () => {
    const { sender } = senderReturning(() => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    });
    const err = await sendError(sender.send(msg));
    expect(err.retryable).toBe(true);
    expect(err.status).toBeUndefined();
    expect((err.cause as Error).name).toBe('TimeoutError');
  });

  it('a network error is retryable', async () => {
    const { sender } = senderReturning(() => {
      throw new TypeError('fetch failed');
    });
    expect((await sendError(sender.send(msg))).retryable).toBe(true);
  });
});
