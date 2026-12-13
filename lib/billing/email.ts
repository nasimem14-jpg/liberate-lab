import type { BillingConfig } from "./config";
import { LOGIN_MINUTES } from "./tokens";

export async function sendLoginEmail(config: BillingConfig, f: typeof fetch, to: string, link: string): Promise<void> {
  const response = await f("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: config.emailFrom,
      to: [to],
      subject: "Tu enlace de acceso a Liberate Lab",
      text: `Entra a Liberate Lab con este enlace (caduca en ${LOGIN_MINUTES} minutos y solo sirve una vez):\n\n${link}\n\nSi no lo has pedido tú, ignora este mensaje.`,
      html: `<p>Entra a Liberate Lab con este enlace. Caduca en ${LOGIN_MINUTES} minutos y solo sirve una vez:</p><p><a href="${link}">Acceder a Liberate Lab</a></p><p>Si no lo has pedido tú, ignora este mensaje.</p>`
    }),
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error(`El servicio de correo respondió HTTP ${response.status}.`);
}
