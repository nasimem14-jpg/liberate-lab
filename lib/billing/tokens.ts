import { createHash, randomBytes } from "node:crypto";

export const SESSION_COOKIE = "liberate_session";
export const SESSION_DAYS = 30;
export const LOGIN_MINUTES = 15;

export const newToken = () => randomBytes(32).toString("base64url");
/** En la base de datos solo se guarda el hash: un volcado de la base no permite entrar. */
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
