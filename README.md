# Sandro — WhatsApp de Altera Studio

Bot que contesta el WhatsApp de Altera Studio (+52 442 137 5140) y califica a los clientes nuevos.
Corre en **Cloudflare Workers** (plan gratuito, no se duerme) y guarda conversaciones y leads en **D1**.

## Cómo decide qué responder

1. **Claude** (con `ANTHROPIC_API_KEY`) platica con el cliente y pide 4 datos, uno por uno: servicio, empresa, presupuesto y fecha.
   Nunca escribe precios: si preguntan, manda la guía de paquetes en PDF. El código bloquea montos y links que no correspondan.
   Se presenta una sola vez. Con los 4 datos ofrece agendar una llamada y, solo ahí, menciona el formulario o hablar con una persona.
2. **Preguntas fijas**: si Claude falla (clave, saldo o conexión), hace las mismas 4 preguntas con textos incluidos en el código, en español o inglés.
   La hoja [AlteraBotConfig](https://docs.google.com/spreadsheets/d/1zCXwmkEySkWZCtQ6N12eOVEpWDuu-nGoBHFKsZAFrSE) solo se usa para respuestas propias (con un `INTENT` distinto a los del embudo) cuando el mensaje es exactamente esa palabra.
3. **Pasa a una persona** cuando el cliente la pide, tiene una queja, manda audio o imagen, o es proveedor. Entonces se calla `HANDOFF_HOURS` horas.

Etapas en la tabla `leads`: Curioso (sin datos), Lead (1 a 3), MQL (los 4), SQL (los 4 y pidió persona o llamada).
Para repetir una prueba, escribe `reiniciar sandro` desde el mismo teléfono.
Los teléfonos de la tabla `pruebas` reciben las mismas respuestas, pero quedan con etapa Prueba y no cuentan como posibles clientes. Se agregan solo en D1, nunca aquí, porque el repositorio es público: `INSERT INTO pruebas VALUES ('521XXXXXXXXXX')`.
El link del formulario se cambia con la variable opcional `FORM_URL`.

## Guía de paquetes

`GUIA_URL`: link público y directo al PDF. WhatsApp lo descarga y lo manda como archivo. Para cambiar la guía, reemplaza el archivo o el link; no hace falta tocar el código. Sin ella, Sandro dice que el costo depende del alcance.
`MINIMOS`: presupuestos mínimos por servicio, en texto. Solo le sirven a Sandro para notar un presupuesto muy bajo; nunca los dice.

## Agenda

Sandro ofrece los horarios libres del calendario y crea la llamada con link de Meet. Usa un script de Google (`agenda/`) que corre en la cuenta dueña del calendario:

1. En [script.google.com](https://script.google.com), con la cuenta del estudio, crea un proyecto y pega `Codigo.gs`. En **Configuración del proyecto** activa "Mostrar el archivo de manifiesto" y pega `appsscript.json`.
2. Ejecuta la función `instalar`, acepta los permisos y copia la clave que aparece en el registro.
3. **Implementar → Nueva implementación → Aplicación web** (ejecutar como: tú; acceso: cualquier persona). Copia el link que termina en `/exec`.
4. En el Worker agrega como *Secret* `AGENDA_URL` (el link) y `AGENDA_CLAVE` (la clave).

Días, horas, duración y anticipación se cambian en `HORARIO`, al inicio de `Codigo.gs`. Lo que esté ocupado en el calendario no se ofrece.
Contra bromas y bots, Sandro agenda solo con los 4 datos, una llamada pendiente por teléfono y 2 al mes, 4 por día y 8 nuevas cada 24 horas. Al llegar a un límite, el equipo confirma a mano. Los límites están en `src/index.js` (`POR_CLIENTE`, `POR_DIA`, `NUEVAS_24H`).
Necesita `APP_SECRET`: sin él cualquiera podría mandar mensajes falsos, así que la agenda queda apagada.
Sin `AGENDA_URL`, Sandro invita a llenar el formulario y pasa al equipo a quien pida una llamada.

## Avisos al equipo

Cada vez que Sandro pasa un chat o agenda una llamada, manda un WhatsApp a los números de `TEAM_PHONES` con el cliente, su teléfono, el motivo y los datos que dio.
Sin `TEAM_PHONES` no avisa a nadie. Se configura en el Worker → **Settings → Variables and Secrets**:

- `TEAM_PHONES` (como *Secret*, el repositorio es público): números con lada de país, separados por coma.
- `TEAM_TEMPLATE`: nombre de la plantilla de Meta para el aviso. Sin ella, WhatsApp solo entrega el aviso si ese número le escribió a Sandro en las últimas 24 horas.
- `TEAM_TEMPLATE_LANG`: idioma de la plantilla; si falta, `es_MX`.

La plantilla lleva 4 variables en el cuerpo (cliente, teléfono, motivo, detalle) y un botón de respuesta rápida "Reactivar a Sandro".

Para que Sandro vuelva a contestar antes de que termine la pausa, desde un número del equipo:

- toca **Reactivar a Sandro** en el aviso, o
- escribe `activar 4421234567`. Con `pausados` ves la lista de chats en pausa.

Estas órdenes necesitan `APP_SECRET`. `/health` muestra en `avisos_equipo` si el último aviso se entregó.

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
