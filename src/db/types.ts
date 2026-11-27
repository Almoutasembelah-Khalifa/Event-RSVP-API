import type { ColumnType, Generated, Selectable } from 'kysely';

// pg returns timestamptz as Date; inserts and updates also accept ISO strings.
type Timestamp = ColumnType<Date, Date | string, Date | string>;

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

export interface Database {
  users: UsersTable;
  events: EventsTable;
}

export type User = Selectable<UsersTable>;
export type Event = Selectable<EventsTable>;
