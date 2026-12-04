// Uso: DATABASE_URL=... npm run migrate
import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

if (!process.env.DATABASE_URL) {
  console.error("Falta DATABASE_URL.");
  process.exit(1);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const dir = new URL("../migrations/", import.meta.url);
  for (const file of (await readdir(dir)).filter(f => f.endsWith(".sql")).sort()) {
    await client.query("BEGIN");
    await client.query(await readFile(new URL(file, dir), "utf8"));
    await client.query("COMMIT");
    console.log(`Aplicada: ${file}`);
  }
} finally {
  await client.end();
}
