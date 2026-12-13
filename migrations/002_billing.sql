-- Cobros y cuentas. Solo añade objetos nuevos (prefijo liberate_) y columnas opcionales.
-- No modifica ni borra tablas, datos ni auditorías existentes.
CREATE TABLE IF NOT EXISTS liberate_users (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE,
  stripe_customer_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS liberate_login_tokens (
  token_hash text PRIMARY KEY,
  email text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE liberate_login_tokens ADD COLUMN IF NOT EXISTS ip_hash text;
CREATE INDEX IF NOT EXISTS liberate_login_tokens_ip_idx ON liberate_login_tokens (ip_hash, created_at);
CREATE INDEX IF NOT EXISTS liberate_login_tokens_email_idx ON liberate_login_tokens (email, created_at);

CREATE TABLE IF NOT EXISTS liberate_sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES liberate_users(id),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Auditoría de un solo uso: cada pago crea un crédito.
CREATE TABLE IF NOT EXISTS liberate_credits (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES liberate_users(id),
  stripe_session_id text NOT NULL UNIQUE,
  payment_intent text,
  consumed_at timestamptz,
  consumed_job_id uuid,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS liberate_credits_user_idx ON liberate_credits (user_id);
CREATE INDEX IF NOT EXISTS liberate_credits_payment_idx ON liberate_credits (payment_intent);

-- Un reembolso puede llegar antes que el aviso del pago: se anota para no regalar el crédito después.
CREATE TABLE IF NOT EXISTS liberate_revoked_payments (
  payment_intent text PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS liberate_subscriptions (
  stripe_subscription_id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES liberate_users(id),
  stripe_customer_id text,
  status text NOT NULL,
  current_period_start timestamptz NOT NULL,
  current_period_end timestamptz NOT NULL,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  audits_used integer NOT NULL DEFAULT 0,
  last_event_created bigint NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS liberate_subscriptions_user_idx ON liberate_subscriptions (user_id);

CREATE TABLE IF NOT EXISTS liberate_stripe_events (
  event_id text PRIMARY KEY,
  type text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);

-- Las auditorías anteriores quedan intactas: las columnas nuevas son opcionales.
ALTER TABLE liberate_audit_jobs
  ADD COLUMN IF NOT EXISTS user_id uuid,
  ADD COLUMN IF NOT EXISTS entitlement text CHECK (entitlement IN ('credit','subscription')),
  ADD COLUMN IF NOT EXISTS credit_id uuid,
  ADD COLUMN IF NOT EXISTS subscription_id text,
  ADD COLUMN IF NOT EXISTS entitlement_period timestamptz,
  ADD COLUMN IF NOT EXISTS entitlement_refunded boolean NOT NULL DEFAULT false;
