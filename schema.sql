-- Tablas de memoria de Sandro (D1)
CREATE TABLE IF NOT EXISTS convos (
  phone TEXT PRIMARY KEY,
  turns TEXT NOT NULL,
  handoff_until INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS seen (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS seen_at ON seen (at);
