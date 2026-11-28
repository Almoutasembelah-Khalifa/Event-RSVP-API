import type { Transaction } from 'kysely';
import type { Database } from '../db/types.js';

export interface PromotionEmail {
  rsvpId: string;
  toEmail: string;
  name: string;
  eventTitle: string;
  startsAt: Date;
}

// Stub until the email_outbox table exists (Day 3); called inside the promotion transaction.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export async function enqueuePromotionEmail(tx: Transaction<Database>, email: PromotionEmail) {}
