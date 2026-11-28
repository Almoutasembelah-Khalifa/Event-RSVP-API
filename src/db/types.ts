import type { ColumnType, Generated, Selectable } from 'kysely';

// pg returns timestamptz as Date; inserts and updates also accept ISO strings.
type Timestamp = ColumnType<Date, Date | string, Date | string>;
type NullableTimestamp = ColumnType<Date | null, Date | string | null, Date | string | null>;

export interface UsersTable {
  id: Generated<string>;
  email: string;
  password_hash: string;
  name: string;
  created_at: Generated<Date>;
}

export interface EventsTable {
  id: Generated<string>;
  organizer_id: string;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: Timestamp;
  ends_at: Timestamp;
  capacity: number;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export type RsvpStatus = 'confirmed' | 'waitlisted' | 'cancelled';

export interface RsvpsTable {
  id: Generated<string>;
  event_id: string;
  user_id: string;
  status: RsvpStatus;
  queued_at: Generated<Date>;
  confirmed_at: NullableTimestamp;
  cancelled_at: NullableTimestamp;
  created_at: Generated<Date>;
}

export interface EmailOutboxTable {
  id: Generated<string>;
  rsvp_id: string;
  to_email: string;
  subject: string;
  body: string;
  status: Generated<'pending' | 'sent' | 'failed'>;
  attempts: Generated<number>;
  last_error: string | null;
  next_attempt_at: Generated<Date>;
  created_at: Generated<Date>;
  sent_at: NullableTimestamp;
}

export interface Database {
  users: UsersTable;
  events: EventsTable;
  rsvps: RsvpsTable;
  email_outbox: EmailOutboxTable;
}

export type User = Selectable<UsersTable>;
export type Event = Selectable<EventsTable>;
export type Rsvp = Selectable<RsvpsTable>;
