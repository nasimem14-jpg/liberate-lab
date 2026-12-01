# Liberate AI Testing Lab

Proyecto Next.js limpio para desplegar en Vercel. **La raíz del proyecto es esta carpeta**: `package.json`, `app/`, `lib/`, etc. No hay una carpeta de proyecto anidada.

## Funciones
- Interfaz responsive en español para iPad, móvil y escritorio.
- 50 perfiles de agentes especializados.
- 50 análisis LLM independientes, con concurrencia máxima de 5.
- Recopila evidencia HTML pública de la URL principal: título, descripción, encabezados, enlaces, imágenes, formularios y texto.
- Informe global, puntuación, hallazgos prioritarios y resultado individual por agente.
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
- La ejecución de 50 llamadas puede tardar y consumir saldo de API. Los límites de duración dependen del plan y configuración de Vercel.
