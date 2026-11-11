// Sandro — bot de WhatsApp de Altera Studio (Cloudflare Workers)
// Recibe el webhook de WhatsApp Cloud API y responde siguiendo el Contact Guide.
//   1) Palabras clave: lee la hoja AlteraBotConfig (o usa las reglas incluidas abajo).
//   2) Claude (opcional): con ANTHROPIC_API_KEY, Claude elige el mensaje de la guía
//      según la conversación. Si falla, cae al modo de palabras clave.
// La memoria de cada conversación vive en la base D1 (binding DB). Sin DB, usa memoria temporal.
//
// Variables (wrangler.toml): PHONE_NUMBER_ID, SHEET_ID, SHEET_NAME, HANDOFF_HOURS, GRAPH_VERSION
// Secretos (wrangler secret put / dashboard): VERIFY_TOKEN, WHATSAPP_TOKEN, APP_SECRET, ANTHROPIC_API_KEY

// ---------- Mensajes del Contact Guide ----------
const FORM = "wealtera.com/es/quote";
const CAL = "https://calendar.app.google/jxfzQqsJNtD8ij7q9";

const MSG = {
  primer_contacto: `¡Hola, ¿cómo estás? 🤍 Muchas gracias por tu interés en nuestro trabajo. En Altera Studio nos especializamos en *Branding, Diseño Web y Diseño de Producto*.\n\nPara conocer los detalles de tu proyecto, cuéntanos sobre él y lo que tienes en mente a través de este formulario: ${FORM}\n\nDespués de recibirlo, te compartiremos la información para que conozcas nuestros servicios y rangos de inversión.`,
  cotizacion_sin_formulario: `¡Claro! Para poder darte una cotización precisa primero necesitamos conocer un poco más sobre tu proyecto, ya que cada proyecto tiene necesidades y alcances diferentes.\n\nPor eso, para nosotros es muy importante que completes nuestro formulario de contacto. Ahí podrás compartirnos algunos detalles sobre tu proyecto y los servicios que te interesan. Con esta información podremos orientarte mejor y compartirte nuestros rangos de inversión.\n\nFormulario: ${FORM}`,
  formulario_recibido: `¡Recibimos tu formulario! Muchas gracias por compartirnos tu proyecto.\n\nYa puedes encontrar en tu correo nuestra *Price Sheet*, donde podrás conocer nuestros servicios, rangos de inversión y proceso de trabajo. Te recomendamos revisar también tu carpeta de Spam o Promociones, ya que en ocasiones puede llegar ahí.\n\nSi nuestros rangos de inversión están alineados con lo que estás buscando, puedes dar el siguiente paso y agendar tu Discovery Call desde el enlace que encontrarás en el correo. También puedes agendarla directamente aquí: ${CAL}\n\n¡Nos encantará conocer más sobre tu proyecto! ✨`,
  agendar_discovery: `¡Perfecto! 🤍 Nos encantaría conocer más sobre tu proyecto. La llamada dura aproximadamente 30 minutos y ahí platicamos sobre lo que necesitas, tus objetivos y el alcance del proyecto para posteriormente prepararte una propuesta personalizada.\n\nPuedes agendarla aquí: ${CAL}`,
  llamada_agendada: `¡Listo! Tu llamada quedó agendada. De la misma forma, si no encuentras la invitación en tu bandeja de entrada, revisa también tu carpeta de Spam.\n¡Nos vemos pronto! Y si necesitas algo mientras tanto, estamos atentos.`,
  un_ultimo_paso: `¡Qué gusto trabajar contigo! En la hoja de la cotización vienen los datos bancarios para poder hacer el anticipo junto con el Contrato y así poder empezar el proyecto. Una vez realizado esto, te mandaremos un correo con el link de acceso para el cronograma del proyecto. Si necesitas factura por favor háznoslo saber.`,
  no_interesado: `No te preocupes! Si más adelante tus necesidades cambian, estaremos encantados de volver a platicarlo contigo. De cualquier forma, muchas gracias por considerar a Altera Studio.`,
  humano: `Perfecto, te contacto con una persona del equipo 👤`,
};

// Reglas incluidas (copia de AlteraBotConfig/Sheet1). Se usan si no se puede leer la hoja.
const BUILTIN = [
  ...["hola", "buenas", "servicios", "información", "informacion", "proyecto"].map((k) => ({ keyword: k, response: MSG.primer_contacto, intent: "primer_contacto", priority: 3 })),
  ...["precio", "precios", "costos", "costo", "cotizar", "cotización", "cotizacion", "cuánto cuesta", "cuanto cuesta"].map((k) => ({ keyword: k, response: MSG.cotizacion_sin_formulario, intent: "cotizacion_sin_formulario", priority: 2 })),
  ...["ya llené", "ya lo llené", "ya envié", "ya lo envié", "llené el formulario"].map((k) => ({ keyword: k, response: MSG.formulario_recibido, intent: "formulario_recibido", priority: 1 })),
  ...["llamada", "discovery", "agendar"].map((k) => ({ keyword: k, response: MSG.agendar_discovery, intent: "agendar_discovery", priority: 2 })),
  ...["ya agendé", "agendé"].map((k) => ({ keyword: k, response: MSG.llamada_agendada, intent: "llamada_agendada", priority: 1 })),
  ...["anticipo", "datos bancarios", "contrato"].map((k) => ({ keyword: k, response: MSG.un_ultimo_paso, intent: "un_ultimo_paso", priority: 1 })),
  ...["no me interesa", "no gracias", "por ahora no", "muy caro"].map((k) => ({ keyword: k, response: MSG.no_interesado, intent: "no_interesado", priority: 1 })),
  ...["humano", "persona", "asesor"].map((k) => ({ keyword: k, response: MSG.humano, intent: "soporte", priority: 1 })),
];

// ---------- Utilidades ----------
const norm = (s) =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9ñ\s]/g, " ").replace(/\s+/g, " ").trim();

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function matchRule(text, rules) {
  const t = ` ${norm(text)} `;
  let best = null;
  for (const r of rules) {
    const k = norm(r.keyword);
    if (!k) continue;
    if (new RegExp(`(^|\\s)${escapeRe(k)}(\\s|$)`).test(t)) {
      // menor PRIORITY gana; a igual prioridad, la frase más larga (más específica)
      if (!best || r.priority < best.priority || (r.priority === best.priority && k.length > norm(best.keyword).length)) best = r;
    }
  }
  return best;
}

export function parseCSV(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export function rulesFromCSV(csv) {
  const [head, ...rows] = parseCSV(csv);
  const idx = (n) => head.findIndex((h) => h.trim().toUpperCase() === n);
  const [K, R, I, P, S, T] = ["KEYWORD", "RESPONSE_ES", "INTENT", "PRIORITY", "STATUS", "TYPE"].map(idx);
  return rows
    .filter((r) => r[K]?.trim() && r[R]?.trim())
    .filter((r) => (r[S] ?? "ON").trim().toUpperCase() === "ON")
    .filter((r) => T < 0 || (r[T] ?? "auto").trim().toLowerCase() !== "manual")
    .map((r) => ({ keyword: r[K].trim(), response: r[R], intent: (r[I] ?? "").trim(), priority: Number(r[P]) || 9 }));
}

let sheetCache = null;
async function getRules(env) {
  if (!env.SHEET_ID) return BUILTIN;
  if (sheetCache && Date.now() - sheetCache.at < 5 * 60_000) return sheetCache.rules;
  try {
    const url = `https://docs.google.com/spreadsheets/d/${env.SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(env.SHEET_NAME || "Sheet1")}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rules = rulesFromCSV(await res.text());
    if (!rules.length) throw new Error("hoja sin reglas activas");
    sheetCache = { rules, at: Date.now() };
    return rules;
  } catch (e) {
    console.error("No pude leer la hoja, uso reglas incluidas:", String(e));
    return sheetCache?.rules ?? BUILTIN;
  }
}

// ---------- Decisión de respuesta ----------
export function keywordReply(text, rules, isFirst) {
  const r = matchRule(text, rules);
  if (r) return { text: r.response, intent: r.intent };
  if (isFirst) return { text: MSG.primer_contacto, intent: "primer_contacto" };
  return null; // sin coincidencia en una conversación ya iniciada: se deja para una persona
}

const SYSTEM = `Eres Sandro, quien atiende el WhatsApp de Altera Studio, estudio de Branding, Diseño Web y Diseño de Producto en México.
Tu objetivo es llevar al prospecto por el proceso: formulario → Price Sheet → Discovery Call (30 min) → propuesta → anticipo.

Responde SOLO con uno de estos mensajes de la guía, copiándolo tal cual (puedes agregar como máximo una frase breve al inicio para conectar con lo que dijo el cliente):

[primer_contacto] ${MSG.primer_contacto}

[cotizacion_sin_formulario] ${MSG.cotizacion_sin_formulario}

[formulario_recibido] ${MSG.formulario_recibido}

[agendar_discovery] ${MSG.agendar_discovery}

[llamada_agendada] ${MSG.llamada_agendada}

[un_ultimo_paso] ${MSG.un_ultimo_paso}

[no_interesado] ${MSG.no_interesado}

Reglas:
- Nunca des precios, rangos, tiempos de entrega, descuentos ni promesas que no estén en los mensajes.
- No confirmes que recibimos un formulario, una llamada o un pago; si el cliente dice que ya lo hizo, usa el mensaje correspondiente sin inventar detalles.
- Si el cliente pide hablar con una persona, tiene una queja, pregunta algo fuera de la guía, o no estás seguro, responde exactamente: [HUMANO]
- Si el cliente escribe en inglés, traduce el mensaje elegido al inglés con el mismo tono.
- Devuelve solo el texto para enviar, sin la etiqueta entre corchetes.`;

async function claudeReply(env, turns) {
  if (!env.ANTHROPIC_API_KEY) return null;
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: env.ANTHROPIC_MODEL || "claude-haiku-5-5", max_tokens: 700, system: SYSTEM, messages: turns.slice(-12) }),
    });
    if (!res.ok) throw new Error(`Anthropic ${res.status}: ${await res.text()}`);
    const data = await res.json();
    const out = (data.content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
    return out || null;
  } catch (e) {
    console.error("Claude falló, uso palabras clave:", String(e));
    return null;
  }
}


// ---------- Memoria de conversación ----------
// D1 si existe el binding DB; si no, un Map temporal (se pierde cuando Cloudflare recicla el worker).
const mem = new Map();
const memSeen = new Set();
let schemaReady = false;

// Crea las tablas la primera vez (no hace falta correr migraciones a mano).
async function ensureSchema(env) {
  if (schemaReady || !env.DB) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS convos (phone TEXT PRIMARY KEY, turns TEXT NOT NULL, handoff_until INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, at INTEGER NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS seen_at ON seen (at)"),
  ]);
  schemaReady = true;
}

async function loadConvo(env, phone) {
  if (env.DB) {
    const row = await env.DB.prepare("SELECT turns, handoff_until FROM convos WHERE phone = ?").bind(phone).first();
    return row ? { turns: JSON.parse(row.turns), handoffUntil: row.handoff_until || 0 } : { turns: [], handoffUntil: 0 };
  }
  return mem.get(phone) ?? { turns: [], handoffUntil: 0 };
}

async function saveConvo(env, phone, c) {
  c.turns = c.turns.slice(-20);
  if (env.DB) {
    await env.DB.prepare(
      "INSERT INTO convos (phone, turns, handoff_until, updated_at) VALUES (?1, ?2, ?3, ?4) " +
      "ON CONFLICT(phone) DO UPDATE SET turns = ?2, handoff_until = ?3, updated_at = ?4"
    ).bind(phone, JSON.stringify(c.turns), c.handoffUntil || 0, Date.now()).run();
  } else mem.set(phone, c);
}

// Devuelve true si el mensaje ya se había procesado (Meta reintenta webhooks).
async function alreadySeen(env, id) {
  if (env.DB) {
    const r = await env.DB.prepare("INSERT OR IGNORE INTO seen (id, at) VALUES (?, ?)").bind(id, Date.now()).run();
    if (Math.random() < 0.02) await env.DB.prepare("DELETE FROM seen WHERE at < ?").bind(Date.now() - 7 * 864e5).run(); // limpieza ocasional
    return (r.meta?.changes ?? 0) === 0;
  }
  if (memSeen.has(id)) return true;
  memSeen.add(id);
  if (memSeen.size > 5000) memSeen.clear();
  return false;
}


// ---------- WhatsApp ----------
const graph = (env) => `https://graph.facebook.com/${env.GRAPH_VERSION || "v23.0"}/${env.PHONE_NUMBER_ID}/messages`;

async function sendText(env, to, body) {
  try {
    const res = await fetch(graph(env), {
      method: "POST",
      headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to, type: "text", text: { body, preview_url: true } }),
    });
    if (!res.ok) console.error("Error al enviar:", res.status, await res.text());
    else console.log("Respuesta enviada a", to.slice(0, -4) + "****");
  } catch (e) {
    console.error("Error de red al enviar:", String(e));
  }
}

async function markRead(env, id) {
  await fetch(graph(env), {
    method: "POST",
    headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: id }),
  }).catch(() => {});
}

async function validSignature(env, raw, header) {
  if (!env.APP_SECRET) return true; // sin secreto configurado no se valida (configúralo en producción)
  if (!header || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.APP_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, raw));
  const hex = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
  const given = header.slice(7);
  if (given.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

async function handleMessage(env, m) {
  await ensureSchema(env);
  if (!m?.id || (await alreadySeen(env, m.id))) return;
  const handoffMs = Number(env.HANDOFF_HOURS || 12) * 3600_000;
  const from = m.from;
  const c = await loadConvo(env, from);
  const text =
    m.type === "text" ? m.text?.body ?? "" :
    m.type === "button" ? m.button?.text ?? "" :
    m.type === "interactive" ? (m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "") : "";

  await markRead(env, m.id);

  if (c.handoffUntil && Date.now() < c.handoffUntil) { console.log("En manos de una persona; el bot no responde"); return; }

  if (!text.trim()) {
    await sendText(env, from, "¡Gracias por tu mensaje! 🤍 Por ahora solo puedo leer texto; en breve una persona del equipo lo revisa.");
    c.handoffUntil = Date.now() + handoffMs;
    await saveConvo(env, from, c);
    return;
  }

  const isFirst = c.turns.length === 0;
  c.turns.push({ role: "user", content: text });

  let reply = await claudeReply(env, c.turns);
  if (reply === null) {
    const k = keywordReply(text, await getRules(env), isFirst);
    reply = k ? (k.intent === "soporte" ? "[HUMANO]" : k.text) : "[HUMANO]";
  }

  if (reply.includes("[HUMANO]")) {
    reply = MSG.humano;
    c.handoffUntil = Date.now() + handoffMs;
    console.log("Handoff a humano solicitado");
  }

  c.turns.push({ role: "assistant", content: reply });
  await saveConvo(env, from, c);
  await sendText(env, from, reply);
}

// ---------- Worker ----------
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    if (url.pathname === "/" || url.pathname === "/health") {
      const missing = ["VERIFY_TOKEN", "WHATSAPP_TOKEN", "PHONE_NUMBER_ID"].filter((k) => !env[k]);
      return Response.json({ ok: missing.length === 0, bot: "Sandro", missing, mode: env.ANTHROPIC_API_KEY ? "claude+keywords" : "keywords", sheet: !!env.SHEET_ID, memory: env.DB ? "d1" : "temporal" });
    }

    if (url.pathname !== "/webhook") return new Response("Not found", { status: 404 });

    if (req.method === "GET") {
      const ok = url.searchParams.get("hub.mode") === "subscribe" && env.VERIFY_TOKEN && url.searchParams.get("hub.verify_token") === env.VERIFY_TOKEN;
      return ok ? new Response(url.searchParams.get("hub.challenge") ?? "") : new Response("Forbidden", { status: 403 });
    }

    if (req.method === "POST") {
      const raw = new Uint8Array(await req.arrayBuffer());
      if (!(await validSignature(env, raw, req.headers.get("x-hub-signature-256")))) return new Response("Bad signature", { status: 401 });
      let body;
      try { body = JSON.parse(new TextDecoder().decode(raw)); } catch { return new Response("Bad JSON", { status: 400 }); }
      // Responder 200 de inmediato y procesar después
      ctx.waitUntil((async () => {
        try {
          for (const entry of body.entry ?? [])
            for (const ch of entry.changes ?? []) {
              const v = ch.value ?? {};
              if (env.PHONE_NUMBER_ID && v.metadata?.phone_number_id && v.metadata.phone_number_id !== env.PHONE_NUMBER_ID) continue;
              for (const m of v.messages ?? []) await handleMessage(env, m);
            }
        } catch (e) { console.error("Error procesando webhook:", e); }
      })());
      return new Response("OK");
    }

    return new Response("Method not allowed", { status: 405 });
  },
};
