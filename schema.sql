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
CREATE TABLE IF NOT EXISTS leads (
  phone TEXT PRIMARY KEY,
  nombre_wa TEXT,
  etapa TEXT NOT NULL, -- Curioso, Lead, MQL, SQL, No aplica o Prueba
  tipo TEXT,
  servicio TEXT,
  empresa TEXT,
  presupuesto TEXT,
  fecha TEXT,
  pidio_persona INTEGER NOT NULL DEFAULT 0,
  creado_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS estado (
  clave TEXT PRIMARY KEY,
  valor TEXT NOT NULL,
  at INTEGER NOT NULL
);
-- Teléfonos de prueba, como los manda Meta (521... en México): su etapa siempre es Prueba
CREATE TABLE IF NOT EXISTS pruebas (
  phone TEXT PRIMARY KEY
);
