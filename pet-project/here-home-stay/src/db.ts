import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Db = DatabaseSync;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'chatting',
  draft TEXT NOT NULL DEFAULT '{}',
  last_booking_id TEXT,
  msg_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS bookings (
  id TEXT PRIMARY KEY,
  conversation_id TEXT,
  check_in TEXT NOT NULL,
  check_out TEXT NOT NULL,
  guest_count INTEGER NOT NULL,
  room_id TEXT,
  customer_name TEXT NOT NULL,
  contact TEXT NOT NULL,
  contact_consent_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','contacted','closed')),
  idempotency_key TEXT NOT NULL UNIQUE,
  sheet_synced INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS usage (
  day TEXT PRIMARY KEY,
  chats INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0
);
`;

export function openDb(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  const cols = db.prepare('PRAGMA table_info(bookings)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'sheet_synced')) {
    db.exec('ALTER TABLE bookings ADD COLUMN sheet_synced INTEGER NOT NULL DEFAULT 0');
  }
  const mcols = db.prepare('PRAGMA table_info(messages)').all() as { name: string }[];
  if (!mcols.some((c) => c.name === 'source')) db.exec('ALTER TABLE messages ADD COLUMN source TEXT');
  if (!mcols.some((c) => c.name === 'ms')) db.exec('ALTER TABLE messages ADD COLUMN ms INTEGER');
  if (!mcols.some((c) => c.name === 'timings')) db.exec('ALTER TABLE messages ADD COLUMN timings TEXT');
  if (!mcols.some((c) => c.name === 'intent')) db.exec('ALTER TABLE messages ADD COLUMN intent TEXT');
  const ccols = db.prepare('PRAGMA table_info(conversations)').all() as { name: string }[];
  for (const [n, t] of [['outcome', 'TEXT'], ['outcome_note', 'TEXT'], ['issues', 'TEXT'], ['analyzed_at', 'TEXT'], ['human_requested_at', 'TEXT']] as const) {
    if (!ccols.some((c) => c.name === n)) db.exec(`ALTER TABLE conversations ADD COLUMN ${n} ${t}`);
  }
  return db;
}
