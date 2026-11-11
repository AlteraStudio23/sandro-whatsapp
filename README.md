# Sandro — WhatsApp de Altera Studio

Bot que contesta el WhatsApp de Altera Studio (+52 442 137 5140) siguiendo el **Contact Guide**:
primer contacto → formulario → Price Sheet → Discovery Call → propuesta → anticipo.
Corre en **Cloudflare Workers** (plan gratuito, no se duerme) y guarda la memoria de cada conversación en **D1**.

## Cómo decide qué responder

1. **Palabras clave** de la hoja [AlteraBotConfig](https://docs.google.com/spreadsheets/d/1zCXwmkEySkWZCtQ6N12eOVEpWDuu-nGoBHFKsZAFrSE) (pestaña `Sheet1`).
   Solo usa filas con `STATUS = ON` y `TYPE` distinto de `manual`. Si no puede leer la hoja, usa una copia incluida en el código.
   La hoja debe estar compartida como **"Cualquier persona con el enlace puede ver"**. Los cambios se toman en máximo 5 minutos.
2. **Claude (opcional):** con `ANTHROPIC_API_KEY`, Claude elige el mensaje de la guía según la conversación.
   Solo usa los textos de la guía y nunca da precios. Si falla, vuelve a las palabras clave.
3. **Pasa a una persona** y se calla `HANDOFF_HOURS` horas cuando el cliente pide un humano, manda audio/imagen
   o escribe algo que no entiende. Para reactivar a Sandro antes, borra la fila del cliente en la tabla `convos` de D1.

## Desplegar (gratis)

1. Cloudflare → **Workers & Pages → Create → Import a repository** → elige este repositorio y despliega.
   El primer deploy crea la base `sandro-db` automáticamente; las tablas se crean solas.
2. En el Worker → **Settings → Variables and Secrets**, agrega como *Secret*:
   - `VERIFY_TOKEN`: una frase larga aleatoria (la misma va en Meta).
   - `WHATSAPP_TOKEN`: token de usuario del sistema de Meta, solo con la app y la cuenta de WhatsApp de Altera.
   - `APP_SECRET`: App Dashboard de Meta → Configuración → Básica → Clave secreta de la app.
   - `ANTHROPIC_API_KEY`: opcional. Ponle un tope de gasto mensual.
3. Abre `https://sandro-whatsapp.<tu-subdominio>.workers.dev/health`. Debe decir `"ok": true` y `"memory": "d1"`.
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
