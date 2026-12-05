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
