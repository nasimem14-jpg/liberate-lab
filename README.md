# Liberate AI Testing Lab

Proyecto Next.js limpio para desplegar en Vercel. **La raíz del proyecto es esta carpeta**: `package.json`, `app/`, `lib/`, etc. No hay una carpeta de proyecto anidada.

## Funciones
- Interfaz responsive en español para iPad, móvil y escritorio.
- 100 perfiles de agentes en 10 categorías (10 por categoría).
- Un análisis LLM por agente, con 4 simultáneos como máximo por petición y reintentos ante errores temporales.
- Con `DATABASE_URL`: auditorías recuperables en PostgreSQL. Sin ella: modo por lotes, sin recuperación.
- Recopila evidencia HTML pública de la URL principal: título, descripción, encabezados, enlaces, imágenes, formularios y texto.
- Informe global con conclusiones, hallazgos sin duplicados evidentes, distinción entre evidencia citada e hipótesis y resultado por agente.
- Exportación del informe en JSON.

## Desplegar en Vercel desde GitHub
1. Sube **el contenido de esta carpeta**, no la carpeta contenedora, a la raíz del repositorio `lab-liberate`.
2. En Vercel, abre el proyecto `lab-liberate` → Settings → General. Comprueba que **Root Directory** esté vacío o `./` (no selecciones una subcarpeta antigua).
3. En Build & Development Settings, deja Framework Preset en **Next.js**. Build Command y Output Directory deben usar los valores por defecto.
4. En Settings → Environment Variables, añade `OPENAI_API_KEY` con tu clave privada. Opcional: `OPENAI_MODEL` con `gpt-4.1-mini`.
5. Guarda y ve a Deployments → Redeploy, o haz un nuevo commit en GitHub.

## Importante
- Nunca pongas la clave OpenAI en archivos del repositorio, código del navegador o capturas públicas.
- La API de OpenAI requiere facturación/crédito independiente de ChatGPT.
- Los agentes evalúan la misma evidencia pública desde roles diferentes. No son navegadores autónomos, no crean cuentas, no hacen clic ni prueban conversaciones privadas.
- Solo analiza webs propias o para las que tengas autorización. La puntuación es heurística, no certificación, auditoría de seguridad ni evaluación clínica.
- La ejecución de 100 llamadas (aproximadamente el doble de coste que con 50) puede tardar y consumir saldo de API. Los límites de duración dependen del plan y configuración de Vercel.

## Recuperación de auditorías (opcional)
1. Haz una copia de seguridad de la base de datos y prueba primero en una de pruebas.
2. Aplica la migración: `DATABASE_URL=... npm run migrate` (solo crea tablas `liberate_*`).
3. Añade `DATABASE_URL` en el entorno de la app.

Si se cierra la página o se corta una petición, vuelve a lanzar la misma URL desde el mismo navegador: se reanuda y no repite los agentes completados. No hay un worker en segundo plano: la auditoría avanza mientras la página está abierta.

## Pruebas
`npm test`. Las de PostgreSQL necesitan `psql` y `TEST_DATABASE_URL` apuntando a una base **vacía y desechable**.

## Cobros (opcional, apagados por defecto)
Plan de un solo uso (1 € + impuestos, una auditoría) y plan mensual (15 € + impuestos, hasta 50 auditorías al mes) con Stripe. Sin `BILLING_ENABLED=true` la app funciona exactamente como antes.

**Seguridad:** si `BILLING_ENABLED=true` y falta alguna variable, las auditorías se **bloquean** (nunca se regalan). Con los cobros activos, la ruta antigua `/api/audit` queda cerrada y cada auditoría solo la ve su propietario.

### Configuración en Stripe (primero en modo de pruebas)
1. Crea dos precios: **pago único 1 €** y **recurrente mensual 15 €**, ambos con comportamiento fiscal *exclusivo* (el impuesto se suma al pagar). Copia sus ids `price_...`.
2. Webhook en `https://TU_DOMINIO/api/stripe/webhook` con los eventos: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `charge.refunded`, `charge.dispute.created`. Copia el secreto `whsec_...`.
3. Activa el portal de clientes (Ajustes → Facturación → Portal de clientes) para que cada cliente pueda cancelar.
4. Impuestos: si quieres que Stripe los calcule, activa Stripe Tax, registra dónde cobras y pon `STRIPE_AUTOMATIC_TAX=true`. En Stripe el importe puede aparecer con el nombre del impuesto; la interfaz de la app solo dice «+ impuestos».
5. **Código de descuento:** crea un cupón y un código promocional en Stripe. Se escribe en la pantalla de pago; no hay que tocar el código.

### Variables de entorno nuevas (no cambian las existentes)
`BILLING_ENABLED=true`, `APP_URL` (origen https, sin ruta), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_SINGLE`, `STRIPE_PRICE_MONTHLY`, `DATABASE_URL`. Opcionales: `MONTHLY_AUDIT_LIMIT` (50), `STRIPE_AUTOMATIC_TAX`, `STRIPE_REQUIRE_TERMS` (exige aceptar tus condiciones; configura su URL en Stripe).

Acceso: email y contraseña (mínimo 10 caracteres, guardada con scrypt) dentro de la app, sin enviar correos. Aún no hay "he olvidado mi contraseña" (requeriría correo). Precios ya creados en Stripe: `STRIPE_PRICE_SINGLE=price_1UmBnh3HkmNZetSwvPIFr3t5`, `STRIPE_PRICE_MONTHLY=price_1UmBni3HkmNZetSw7vd4Dq1m`.

### Puesta en marcha
Copia de seguridad de la base de datos, `DATABASE_URL=... npm run migrate` (la migración 002 solo añade tablas `liberate_*` y columnas opcionales) y después las variables. Prueba con claves `sk_test_` antes de pasar a producción.

### Antes de cobrar de verdad
Necesitas alta fiscal, condiciones de uso, política de privacidad y revisar con tu gestor el aviso de desistimiento que se muestra al pagar (`WITHDRAWAL_NOTICE` en `lib/billing/stripe.ts`). Si una auditoría falla porque la web no responde, se devuelve la auditoría gastada.
