CREATE TABLE rooms (
  code TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX rooms_by_expiry ON rooms (expires_at);
--> statement-breakpoint
CREATE TABLE room_entries (
  client TEXT NOT NULL,
  minute INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  PRIMARY KEY (client, minute)
);
--> statement-breakpoint
CREATE INDEX room_entries_by_minute ON room_entries (minute);
