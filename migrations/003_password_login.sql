-- Acceso con email y contraseña. Solo añade una columna opcional y una tabla nueva.
ALTER TABLE liberate_users ADD COLUMN IF NOT EXISTS password_hash text;

CREATE TABLE IF NOT EXISTS liberate_auth_attempts (
  id bigserial PRIMARY KEY,
  email text,
  ip_hash text,
  ok boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS liberate_auth_attempts_email_idx ON liberate_auth_attempts (email, created_at);
CREATE INDEX IF NOT EXISTS liberate_auth_attempts_ip_idx ON liberate_auth_attempts (ip_hash, created_at);
