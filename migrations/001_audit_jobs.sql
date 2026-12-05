-- Solo añade objetos nuevos con prefijo liberate_. No modifica ni borra nada existente.
CREATE TABLE IF NOT EXISTS liberate_audit_jobs (
  id uuid PRIMARY KEY,
  url text NOT NULL,
  model text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed')),
  evidence jsonb,
  agents_total integer NOT NULL CHECK (agents_total > 0),
  lease_owner text,
  lease_expires_at timestamptz,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS liberate_audit_results (
  job_id uuid NOT NULL REFERENCES liberate_audit_jobs(id),
  agent_id integer NOT NULL,
  status text NOT NULL CHECK (status IN ('completed','error')),
  result jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, agent_id)
);
