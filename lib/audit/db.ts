import { Pool } from "pg";
import { createStore, type Query, type Store } from "./store";

let query: Query | null = null;
let store: Store | null = null;

/** Devuelve null si no hay DATABASE_URL. */
export function getQuery(): Query | null {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) return null;
  if (!query) {
    const pool = new Pool({ connectionString, max: 5 });
    pool.on("error", error => console.error("PostgreSQL:", error.message));
    query = async (sql, params) => (await pool.query(sql, params as any[])).rows;
  }
  return query;
}

/** Devuelve null si no hay DATABASE_URL: la app usa entonces el modo por lotes. */
export function getStore(): Store | null {
  const q = getQuery();
  if (!q) return null;
  return (store ??= createStore(q));
}
