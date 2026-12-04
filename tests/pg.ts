// Adaptador de pruebas: ejecuta SQL real en PostgreSQL mediante psql (no sustituye a `pg` en la app).
import { spawn } from "node:child_process";
import type { Query } from "../lib/audit/store";

export const url = process.env.TEST_DATABASE_URL || "";

export function psql(sql: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("psql", [url, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"]);
    let out = "", err = "";
    child.stdout.on("data", d => (out += d));
    child.stderr.on("data", d => (err += d));
    child.on("error", reject);
    child.on("close", code => (code === 0 ? resolve(out.trim()) : reject(new Error(err))));
    child.stdin.end(sql);
  });
}

const literal = (value: unknown) =>
  value === null || value === undefined ? "NULL" : `'${String(value).replace(/'/g, "''")}'`;

export const query: Query = async (sql, params = []) => {
  const bound = sql.replace(/\$(\d+)/g, (_, n) => literal(params[Number(n) - 1]));
  if (!/^\s*(SELECT|WITH)|RETURNING/i.test(bound)) {
    await psql(bound);
    return [];
  }
  return JSON.parse((await psql(`WITH q AS (${bound}) SELECT coalesce(json_agg(q), '[]') FROM q`)) || "[]");
};
