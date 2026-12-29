# Sandro — WhatsApp de Altera Studio

Bot que contesta el WhatsApp de Altera Studio (+52 442 137 5140) y califica a los clientes nuevos.
Corre en **Cloudflare Workers** (plan gratuito, no se duerme) y guarda conversaciones y leads en **D1**.

## Cómo decide qué responder

1. **Claude** (con `ANTHROPIC_API_KEY`) platica con el cliente y pide 4 datos, uno por uno: servicio, empresa, presupuesto y fecha.
   Nunca da precios; el código bloquea montos y links que no correspondan.
   Se presenta una sola vez. Con los 4 datos invita a pedir la cotización en el formulario y, solo ahí, ofrece hablar con una persona.
2. **Preguntas fijas**: si Claude falla (clave, saldo o conexión), hace las mismas 4 preguntas con textos incluidos en el código, en español o inglés.
   La hoja [AlteraBotConfig](https://docs.google.com/spreadsheets/d/1zCXwmkEySkWZCtQ6N12eOVEpWDuu-nGoBHFKsZAFrSE) solo se usa para respuestas propias (con un `INTENT` distinto a los del embudo) cuando el mensaje es exactamente esa palabra.
3. **Pasa a una persona** cuando el cliente la pide, tiene una queja, manda audio o imagen, o es proveedor. Entonces se calla `HANDOFF_HOURS` horas.

Etapas en la tabla `leads`: Curioso (sin datos), Lead (1 a 3), MQL (los 4), SQL (los 4 y pidió persona o llamada).
Para repetir una prueba, escribe `reiniciar sandro` desde el mismo teléfono.
Los teléfonos de la tabla `pruebas` reciben las mismas respuestas, pero quedan con etapa Prueba y no cuentan como posibles clientes. Se agregan solo en D1, nunca aquí, porque el repositorio es público: `INSERT INTO pruebas VALUES ('521XXXXXXXXXX')`.
El link del formulario se cambia con la variable opcional `FORM_URL`.

## Desplegar (gratis)

1. Cloudflare → **Workers & Pages → Create → Import a repository** → elige este repositorio y despliega.
   Las tablas de la base `sandro-db` se crean solas.
2. En el Worker → **Settings → Variables and Secrets**, agrega como *Secret*:
   - `VERIFY_TOKEN`: una frase larga aleatoria (la misma va en Meta).
   - `WHATSAPP_TOKEN`: token de usuario del sistema de Meta, solo con la app y la cuenta de WhatsApp de Altera.
   - `APP_SECRET`: App Dashboard de Meta → Configuración → Básica → Clave secreta de la app.
   - `ANTHROPIC_API_KEY`: sin ella usa las preguntas fijas. Ponle un tope de gasto mensual.
3. Abre `https://sandro-whatsapp.<tu-subdominio>.workers.dev/health`. Debe decir `"ok": true`, `"memory": "d1"` y `"claude": "clave válida"`.
4. En Meta, configura el webhook de la app:
   - URL de callback: `https://sandro-whatsapp.<tu-subdominio>.workers.dev/webhook`
   - Token de verificación: el mismo `VERIFY_TOKEN`.
   - Campo: `messages`.

Cada `git push` a `main` vuelve a desplegar.

## Desarrollo

```bash
npm install
npm test      # pruebas sin red (D1 simulado con SQLite)
npm run dev   # servidor local con wrangler
```
