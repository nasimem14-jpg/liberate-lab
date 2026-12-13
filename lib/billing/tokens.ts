import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "liberate_session";
export const SESSION_DAYS = 30;

export const newToken = () => randomBytes(32).toString("base64url");
/** En la base de datos solo se guarda el hash: un volcado de la base no permite entrar. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, 32, { N: 16384, r: 8, p: 1 }, (error, key) => (error ? reject(error) : resolve(key)))
  );

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("base64")}$${(await derive(password, salt)).toString("base64")}`;
}

export async function checkPassword(password: string, stored: string | null): Promise<boolean> {
  const [kind, salt, key] = (stored ?? "").split("$");
  // Sin cuenta o sin contraseña también se hace el cálculo, para que el tiempo no delate si el email existe.
  const saltBuffer = kind === "scrypt" && salt ? Buffer.from(salt, "base64") : Buffer.alloc(16);
  const expected = kind === "scrypt" && key ? Buffer.from(key, "base64") : Buffer.alloc(32);
  const actual = await derive(password, saltBuffer);
  return kind === "scrypt" && expected.length === actual.length && timingSafeEqual(expected, actual);
}
