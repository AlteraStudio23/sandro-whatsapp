import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import * as W from "./src/index.js";

// D1, WhatsApp, la hoja y Claude están simulados: no sale nada a internet.
const db = new DatabaseSync(":memory:");
const st = (sql, a = []) => ({
  bind: (...x) => st(sql, x),
  first: async () => db.prepare(sql).get(...a) ?? null,
  all: async () => ({ results: db.prepare(sql).all(...a) }),
  run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...a).changes) } }),
});
const DB = {
  prepare: (s) => st(s),
  batch: async (l) => {
    for (const x of l) await x.run();
  },
};
// D1/SQLite: parámetros ?1 repetidos
let sent = [],
  avisos = [],
  calls = [],
  headers = [],
  hojas = [],
  docs = [],
  agenda = null,
  citas = [],
  claude = () => {
    throw 0;
  },
  csv = "";
globalThis.fetch = async (u, o = {}) => {
  u = String(u);
  if (u.includes("graph.facebook")) {
    const b = JSON.parse(o.body);
    if (b.type === "text") sent.push(b.text.body);
    if (b.type === "document") docs.push(b.document);
    if (b.type === "interactive" || b.type === "template") avisos.push(b);
    return new Response("{}");
  }
  if (u.includes("docs.google")) {
    hojas.push(u);
    return typeof csv === "function" ? csv() : new Response(csv);
  }
  if (u.includes("script.google")) {
    const b = JSON.parse(o.body);
    if (b.accion === "agendar") citas.push(b);
    return agenda(b);
  }
  if (u.includes("/v1/models")) return new Response("{}", { status: 200 });
  const b = JSON.parse(o.body);
  calls.push(b);
  headers.push(o.headers);
  if (b.messages[0].role !== "user") return new Response('{"error":{"message":"first must be user"}}', { status: 400 });
  const r = claude(b);
  if (r instanceof Response) return r;
  return Response.json({
    stop_reason: "end_turn",
    content: [
      { type: "thinking", thinking: "" },
      { type: "text", text: JSON.stringify(r) },
    ],
  });
};
const env = {
  DB,
  VERIFY_TOKEN: "v",
  WHATSAPP_TOKEN: "x",
  PHONE_NUMBER_ID: "1",
  APP_SECRET: "s",
  ANTHROPIC_API_KEY: "k",
  SHEET_ID: "z",
  ESPERA_MS: 5,
};
csv =
  '"KEYWORD","RESPONSE_ES","INTENT","PRIORITY","STATUS","TYPE"\n"hola","Hola, wealtera.com/quote","primer_contacto","3","ON","auto"\n"llamada","Agenda https://calendar.app.google/abc","agendar","2","ON","auto"\n';
let n = 0;
const post = async (from, text, extra = {}, w = W, e = env) => {
  const m = { id: "m" + ++n, from, type: "text", text: { body: text }, ...extra };
  const raw = JSON.stringify({
    entry: [
      { changes: [{ value: { metadata: { phone_number_id: "1" }, contacts: [{ wa_id: from, profile: { name: "N" } }], messages: [m] } }] },
    ],
  });
  let p;
  const r = await w.default.fetch(
    new Request("https://a/webhook", {
      method: "POST",
      body: raw,
      headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", "s").update(raw).digest("hex") },
    }),
    e,
    { waitUntil: (x) => (p = x) },
  );
  assert.equal(r.status, 200);
  await p;
  return raw;
};
const lead = (p) => db.prepare("select * from leads where phone=?").get(p);
const R = (mensaje, o = {}) => ({
  mensaje,
  accion: "seguir",
  tipo: "cliente",
  servicio: "",
  empresa: "",
  presupuesto: "",
  fecha: "",
  ...o,
});
let k;
test("calificación completa", async () => {
  claude = () => R("¿Cómo se llama tu marca?", { servicio: "branding" });
  await post("A", "hola, quiero branding");
  assert.equal(lead("A").etapa, "Lead");
  claude = (b) => {
    assert(b.system.includes("servicio: branding"));
    return R("¿Presupuesto?", { empresa: "Lumen" });
  };
  await post("A", "Lumen");
  claude = () => R("Gracias, una persona te escribe. Entendí $30,000.", { presupuesto: "30000", fecha: "enero" });
  await post("A", "$30,000 para enero");
  assert.equal(lead("A").etapa, "MQL");
  assert.equal(sent.length, 3);
  claude = () => R("Con gusto");
  await post("A", "ok");
  assert.equal(sent.length, 4, "sigue atento después de los 4 datos");
});

test("conversación larga: v2 fallaba", async () => {
  claude = () => R("ok");
  for (let i = 0; i < 18; i++) await post("B", "m " + i);
  assert.equal(sent.length, 22);
  assert(sent.slice(4).every((x) => x === "ok"));
});

test("teléfono de prueba: contesta igual, pero no cuenta como posible cliente", async () => {
  db.prepare("insert into pruebas values(?)").run("T");
  claude = () => R("¿Cómo se llama tu marca?", { servicio: "branding" });
  await post("T", "quiero branding");
  assert.equal(sent.at(-1), "¿Cómo se llama tu marca?");
  assert.equal(lead("T").etapa, "Prueba");
  claude = () => R("Gracias, el equipo te escribe.", { empresa: "Lumen", presupuesto: "por definir", fecha: "enero" });
  await post("T", "Lumen, por definir, enero");
  assert.equal(lead("T").etapa, "Prueba");
  await post("T", "reiniciar sandro");
  assert.equal(lead("T"), undefined);
  claude = () => R("hola", { servicio: "web" });
  await post("T", "quiero una web");
  assert.equal(lead("T").etapa, "Prueba", "la marca sobrevive al reinicio");
  await post("U", "quiero una web");
  assert.equal(lead("U").etapa, "Lead", "los demás siguen igual");
});

test("persona", async () => {
  await post("C", "Persona");
  assert.match(sent.at(-1), /persona del equipo/);
  assert.equal(lead("C").pidio_persona, 1);
});

test("precio inventado y link ajeno → preguntas fijas", async () => {
  claude = () => R("Cuesta $15,000");
  await post("D", "cuanto cuesta, hola");
  assert.match(sent.at(-1), /depende del alcance/);
  assert.doesNotMatch(sent.at(-1), /15,000/);
  assert.match(db.prepare("select valor from estado").get().valor, /bloqueado/);
  claude = () => R("ve a evil.com/x");
  await post("D", "web para mi café");
  assert.doesNotMatch(sent.at(-1), /evil/);
});

test("sin clave válida: califica con preguntas fijas", async () => {
  claude = () => new Response('{"error":{"message":"invalid x-api-key"}}', { status: 401 });
  await post("E", "Hola");
  assert.match(sent.at(-1), /Soy Sandro[\s\S]*¿Qué necesitas/);
  await post("E", "Necesito un branding");
  assert.match(sent.at(-1), /¿Cómo se llama tu empresa/);
  await post("E", "¿Cuánto cuesta?");
  assert.match(sent.at(-1), /alcance[\s\S]*¿Cómo se llama tu empresa/);
  assert.equal(lead("E").etapa, "Lead");
  await post("E", "Lumen");
  assert.match(sent.at(-1), /presupuesto/);
  await post("E", "$30,000");
  assert.match(sent.at(-1), /¿Para cuándo/);
  await post("E", "enero");
  assert.match(sent.at(-1), /Ya tengo lo necesario/);
  const { servicio, empresa, presupuesto, fecha, etapa } = lead("E");
  assert.deepEqual([servicio, empresa, presupuesto, fecha, etapa], ["Necesito un branding", "Lumen", "$30,000", "enero", "MQL"]);
  assert.match(sent.at(-1), /cotización[\s\S]*wealtera\.com\/quote[\s\S]*"persona"/);
  await post("E", "ok");
  assert.equal(sent.at(-1), "¡Con gusto! 🤍");
  await post("E", "quiero mi cotización");
  assert.match(sent.at(-1), /wealtera\.com\/quote/);
  await post("E", "persona");
  assert.match(sent.at(-1), /te contacto/);
  assert.equal(lead("E").etapa, "SQL");
  k = sent.length;
  await post("E", "ok");
  assert.equal(sent.length, k, "calla para que siga un socio");
  assert.match(db.prepare("select valor from estado").get().valor, /401/);
});

test("preguntas fijas: inglés, persona, no interesado y dudas", async () => {
  await post("F", "Buenas noches, alguien me puede atender?");
  assert.match(sent.at(-1), /te contacto/);
  await post("L", "Hi, I need a website");
  assert.match(sent.at(-1), /I'm Sandro[\s\S]*What's the name/);
  await post("L", "Lumen");
  assert.match(sent.at(-1), /What budget/);
  await post("M", "hola");
  await post("M", "¿dónde están?");
  assert.match(sent.at(-1), /Buena pregunta[\s\S]*¿Qué necesitas/);
  await post("M", "¿y trabajan sábados?");
  assert.match(sent.at(-1), /te contacto con una persona/);
  await post("N", "hola");
  await post("N", "no me interesa");
  assert.match(sent.at(-1), /No te preocupes/);
  await post("O", "necesito mi factura");
  assert.match(sent.at(-1), /te contacto/);
});

test("ráfaga: un solo mensaje; duplicado", async () => {
  claude = () => R("una");
  k = sent.length;
  const [raw] = await Promise.all([post("G", "hola"), post("G", "quiero web"), post("G", "para mi café")]);
  assert.equal(sent.length, k + 1);
  // Llegan a la vez: importa que no se pierda ninguno, no el orden.
  assert.deepEqual(calls.at(-1).messages.at(-1).content.split("\n").sort(), ["hola", "para mi café", "quiero web"]);
  n = n - 1;
  await post("G", "dup");
  assert.equal(sent.length, k + 1);
});

test("proveedor, audio, firma, health", async () => {
  claude = () => R("Gracias, el equipo lo revisa", { tipo: "proveedor" });
  await post("H", "ofrezco SEO");
  assert.equal(lead("H").etapa, "No aplica");
  await post("I", "", { type: "audio", text: undefined });
  assert.match(sent.at(-1), /solo puedo leer texto/);
  claude = () => R("Hi!", {});
  await post("J", "hello");
  assert.equal(sent.at(-1), "Hi!");
  await post("J", "person");
  assert.match(sent.at(-1), /connect you/);
  assert.equal((await W.default.fetch(new Request("https://a/webhook", { method: "POST", body: "{}" }), env, {})).status, 401);
  const h = await (await W.default.fetch(new Request("https://a/health"), env, {})).json();
  assert.equal(h.version, 3.3);
  assert.equal(h.claude, "clave válida");
  assert.equal(h.memory, "d1");
});

test("historial v2 ignorado y reinicio", async () => {
  db.prepare("insert into convos values(?,?,0,0)").run("K", JSON.stringify([{ role: "user", content: "Lumen 30000 enero" }]));
  claude = (b) => {
    assert(!JSON.stringify(b.messages).includes("Lumen"));
    return R("hey");
  };
  await post("K", "hola");
  assert.equal(sent.at(-1), "hey");
  await post("A", "Reiniciar Sandro");
  assert.equal(lead("A"), undefined);
  claude = () => R("nuevo");
  await post("A", "hola");
  assert.equal(sent.at(-1), "nuevo");
  assert(lead("B"));
});

// ---------- La bienvenida sale una sola vez ----------
const caido = () => new Response('{"error":{"message":"overloaded"}}', { status: 529 });
const estado = () => db.prepare("select valor from estado").get().valor;

test("un saludo a media conversación no repite la bienvenida", async () => {
  claude = caido;
  await post("P", "hola");
  assert.match(sent.at(-1), /Soy Sandro/);
  for (const saludo of ["hola", "Buenas tardes", "info"]) {
    await post("P", saludo);
    assert.doesNotMatch(sent.at(-1), /Soy Sandro/, saludo);
    assert.match(sent.at(-1), /¡Hola![\s\S]*¿Qué necesitas/, saludo);
  }
  await post("P", "branding");
  await post("P", "hola");
  assert.doesNotMatch(sent.at(-1), /Soy Sandro/);
  assert.match(sent.at(-1), /¿Cómo se llama tu empresa/);
  assert.equal(lead("P").empresa, null, "el saludo no se guarda como respuesta");
});

test("un saludo después de un mensaje de Claude tampoco repite la bienvenida", async () => {
  claude = () => R("Cuéntame de tu marca", { servicio: "web" });
  await post("Q", "necesito una web");
  claude = caido;
  await post("Q", "hola");
  assert.match(sent.at(-1), /^¡Hola![\s\S]*¿Cómo se llama tu empresa/);
  assert.doesNotMatch(sent.at(-1), /Soy Sandro/);
});

test("in English, a mid-conversation greeting does not resend the welcome", async () => {
  claude = caido;
  await post("R", "hello");
  assert.match(sent.at(-1), /I'm Sandro/);
  await post("R", "hello");
  assert.match(sent.at(-1), /^Hi![\s\S]*What do you need/);
  assert.doesNotMatch(sent.at(-1), /I'm Sandro/);
});

test("'proyecto' a media conversación no manda la bienvenida de la hoja", async () => {
  csv = '"KEYWORD","RESPONSE_ES","INTENT","PRIORITY","STATUS","TYPE"\n"proyecto","BIENVENIDA DE LA HOJA","primer_contacto","3","ON","auto"\n';
  const w = await import("./src/index.js?proyecto");
  claude = caido;
  hojas = [];
  await post("S", "hola", {}, w);
  await post("S", "proyecto", {}, w);
  assert.equal(hojas.length, 1, "sí leyó la hoja");
  assert.doesNotMatch(sent.at(-1), /BIENVENIDA|Soy Sandro/);
  assert.match(sent.at(-1), /¿Cómo se llama tu empresa/);
});

// ---------- Respuestas con Claude ----------
test("petición a Claude: modelo, clave, formato y datos del lead", async () => {
  claude = () => R("¿Cómo se llama tu marca?", { servicio: "branding" });
  await post("CA", "quiero branding");
  await post("CA", "es para una cafetería");
  const b = calls.at(-1);
  assert.equal(b.model, "claude-haiku-5-5");
  assert.equal(headers.at(-1)["x-api-key"], "k");
  assert.equal(b.output_config.format.type, "json_schema");
  assert.match(b.system, /- servicio: branding\n- empresa: falta/);
  assert.deepEqual(b.messages, [
    { role: "user", content: "quiero branding" },
    { role: "assistant", content: "¿Cómo se llama tu marca?" },
    { role: "user", content: "es para una cafetería" },
  ]);
  assert.equal(estado(), "ok");
  await post("CA", "sigo aquí", {}, W, { ...env, ANTHROPIC_MODEL: "otro-modelo", FORM_URL: "altera.mx/form" });
  assert.equal(calls.at(-1).model, "otro-modelo");
  assert.match(calls.at(-1).system, /altera\.mx\/form/);
});

test("un campo vacío de Claude no borra lo que ya se sabía", async () => {
  claude = () => R("¿Presupuesto?", { servicio: "web", empresa: "Lumen" });
  await post("CB", "web para Lumen");
  claude = () => R("Claro", {});
  await post("CB", "déjame pensarlo");
  assert.deepEqual([lead("CB").servicio, lead("CB").empresa, lead("CB").etapa], ["web", "Lumen", "Lead"]);
});

test("Claude pasa a una persona: Sandro se calla y vuelve al terminar la pausa", async () => {
  claude = () => R("Te contacto con el equipo", { accion: "humano" });
  await post("CC", "quiero agendar una llamada");
  assert.equal(sent.at(-1), "Te contacto con el equipo");
  assert.equal(lead("CC").pidio_persona, 1);
  k = sent.length;
  await post("CC", "¿sigues ahí?");
  assert.equal(sent.length, k, "en pausa no contesta");
  db.prepare("update convos set handoff_until=1 where phone=?").run("CC");
  claude = () => R("Aquí sigo");
  await post("CC", "hola");
  assert.equal(sent.at(-1), "Aquí sigo");
});

test("los 4 datos y pedir persona dan SQL", async () => {
  claude = () => R("Listo", { accion: "humano", servicio: "web", empresa: "Lumen", presupuesto: "por definir", fecha: "sin fecha" });
  await post("CD", "web para Lumen, quiero una llamada");
  assert.equal(lead("CD").etapa, "SQL");
});

test("'cerrar' se despide sin poner pausa", async () => {
  claude = () => R("¡Gracias por escribir!", { accion: "cerrar" });
  await post("CE", "ya no lo necesito");
  assert.equal(sent.at(-1), "¡Gracias por escribir!");
  assert.equal(db.prepare("select handoff_until h from convos where phone=?").get("CE").h, 0);
});

const crudo = (text, stop_reason = "end_turn") => () => Response.json({ stop_reason, content: [{ type: "text", text }] });
for (const [nombre, falla, esperado] of [
  ["error de la API", caido, /529 overloaded/],
  ["sin conexión", () => { throw new Error("sin red"); }, /sin red/],
  ["respuesta cortada", crudo("{}", "max_tokens"), /respuesta incompleta: max_tokens/],
  ["rechazo", crudo("", "refusal"), /respuesta incompleta: refusal/],
  ["JSON inválido", crudo("no soy json"), /JSON/],
  ["mensaje vacío", () => R("  "), /mensaje vacío/],
]) {
  test(`Claude falla (${nombre}): sigue con preguntas fijas y guarda el motivo`, async () => {
    claude = falla;
    const de = "X-" + nombre;
    k = sent.length;
    await post(de, "necesito branding");
    assert.equal(sent.length, k + 1);
    assert.match(sent.at(-1), /¿Cómo se llama tu empresa/);
    assert.equal(lead(de).servicio, "necesito branding");
    assert.match(estado(), esperado);
  });
}

test("sin ANTHROPIC_API_KEY no se llama a Claude", async () => {
  k = calls.length;
  await post("CF", "necesito branding", {}, W, { ...env, ANTHROPIC_API_KEY: undefined });
  assert.equal(calls.length, k);
  assert.match(sent.at(-1), /¿Cómo se llama tu empresa/);
});

test("mensajesParaClaude: empieza con el cliente y junta mensajes seguidos", () => {
  const t = (role, content) => ({ role, content, id: "x" });
  assert.deepEqual(W.mensajesParaClaude([t("assistant", "a"), t("user", "b"), t("user", "c"), t("assistant", "d")]), [
    { role: "user", content: "b\nc" },
    { role: "assistant", content: "d" },
  ]);
});

test("mensajeSeguro: solo montos que dijo el cliente y el link del formulario", () => {
  const dijo = [{ role: "user", content: "tengo $30,000" }];
  const ok = (m) => W.mensajeSeguro(m, dijo, "wealtera.com/quote");
  assert(ok("Entendí $30,000. ¿Para cuándo?"));
  assert(ok("Llena https://www.wealtera.com/quote."));
  assert(!ok("Cuesta $45,000"));
  assert(!ok("Son 500 dólares"));
  assert(!ok("Te doy 15% de descuento"));
  assert(!ok("Agenda en https://calendar.app.google/abc"));
  assert(!ok("Mira wealtera.com/otra"));
});

// ---------- Configuración desde la hoja ----------
// Cada import con ?nombre es un Worker recién arrancado, con la caché de la hoja vacía.
const HOJA = (...filas) => ['"KEYWORD","RESPONSE_ES","RESPONSE_EN","INTENT","PRIORITY","STATUS","STAGE","TYPE"', ...filas].join("\n");
const nuevo = (nombre) => import(`./src/index.js?${nombre}`);

test("hoja: comillas, comas y saltos de línea dentro de una celda", () => {
  const [r] = W.rulesFromCSV(HOJA('"horario","Abrimos ""lunes"",\nde 9 a 6","","info","2","ON","todas","auto"'));
  assert.deepEqual(r, { keyword: "horario", response: 'Abrimos "lunes",\nde 9 a 6', intent: "info", priority: 2 });
  assert.deepEqual(W.parseCSV("a,b\r\nc,d"), [["a", "b"], ["c", "d"]]);
});

test("hoja: ignora filas apagadas, manuales o incompletas", () => {
  const reglas = W.rulesFromCSV(
    HOJA(
      '"si","r","","x","","on","","AUTO"',
      '"apagada","r","","x","1","OFF","","auto"',
      '"manual","r","","x","1","ON","","manual"',
      '"","r","","x","1","ON","","auto"',
      '"vacia","","","x","1","ON","","auto"',
    ),
  );
  assert.deepEqual(reglas.map((r) => [r.keyword, r.priority]), [["si", 9]]);
});

test("hoja: respuesta propia, sin importar acentos ni mayúsculas, con el link vigente", async () => {
  claude = caido;
  csv = HOJA('"Ubicación","Estamos en Querétaro: https://wealtera.com/es/quote","","ubicacion","1","ON","","auto"');
  const w = await nuevo("propia");
  hojas = [];
  await post("HA", "UBICACION", {}, w, { ...env, SHEET_NAME: "Hoja 2", FORM_URL: "altera.mx/form" });
  assert.equal(sent.at(-1), "Estamos en Querétaro: altera.mx/form");
  assert.match(hojas[0], /\/d\/z\/gviz\/tq\?tqx=out:csv&sheet=Hoja%202$/);
  await post("HA", "¿cuál es su ubicación?", {}, w);
  assert.doesNotMatch(sent.at(-1), /Querétaro/, "solo si el mensaje es exactamente la palabra");
});

test("hoja: no se consulta si Claude responde", async () => {
  claude = () => R("Soy Claude");
  const w = await nuevo("claude");
  hojas = [];
  await post("HB", "ubicacion", {}, w);
  assert.equal(sent.at(-1), "Soy Claude");
  assert.equal(hojas.length, 0);
});

test("hoja: se guarda 5 minutos y, si después falla, usa la última copia", async (t) => {
  claude = caido;
  csv = HOJA('"horario","De 9 a 6","","info","1","ON","","auto"');
  const w = await nuevo("cache");
  hojas = [];
  await post("HC", "horario", {}, w);
  await post("HC", "horario", {}, w);
  assert.equal(hojas.length, 1);
  const real = Date.now;
  t.mock.method(Date, "now", () => real() + 6 * 60000);
  csv = () => new Response("", { status: 500 });
  await post("HC", "horario", {}, w);
  assert.equal(hojas.length, 2);
  assert.equal(sent.at(-1), "De 9 a 6");
});

test("hoja caída o vacía desde el arranque: Sandro contesta igual", async () => {
  claude = caido;
  for (const [i, malo] of [() => new Response("", { status: 404 }), HOJA(), () => { throw new Error("sin red"); }].entries()) {
    csv = malo;
    await post("HD" + i, "hola", {}, await nuevo("caida" + i));
    assert.match(sent.at(-1), /Soy Sandro/);
  }
});

test("mensajeSeguro: compara cantidades completas, no pedazos", () => {
  const ok = (cliente, bot) => W.mensajeSeguro(bot, [{ role: "user", content: cliente }], "wealtera.com/quote");
  for (const [cliente, bot] of [
    ["tengo $30,000", "Cuesta $3,000"],
    ["tengo $30,000", "Cuesta $30"],
    ["tengo $30,000", "Son 300 pesos"],
    ["tengo 30 mil", "Cuesta $30 mil 000, o sea $300,000"],
    ["tengo 5", "Cuesta $5 mil"],
    ["somos 3, tel 4421375140", "Cuesta $1,375"],
  ]) assert(!ok(cliente, bot), `debe bloquear: ${cliente} → ${bot}`);
  for (const [cliente, bot] of [
    ["tengo $30,000", "Entendí $30,000.00 MXN."],
    ["30000", "Entendí 30 mil"],
    ["30 mil", "Entendí $30,000"],
    ["30k", "Entendí $30 mil"],
    ["30 000 pesos", "Entendí $30,000"],
    ["entre 30 y 50 mil", "Entendí de $30,000 a $50,000"],
    ["30-50k", "Entendí de 30 a 50 mil"],
    ["2 millones", "Entendí $2,000,000"],
  ]) assert(ok(cliente, bot), `debe permitir: ${cliente} → ${bot}`);
});

// ---------- Presentación única y salida al final ----------
test("instrucciones a Claude: se presenta solo la primera vez y ofrece la salida con los 4 datos", async () => {
  claude = () => R("¡Hola! Soy Sandro. ¿Qué necesitas?");
  await post("Z", "Hola");
  let s = calls.at(-1).system;
  assert.match(s, /Este es tu primer mensaje/);
  assert.match(s, /Mientras falten datos, no ofrezcas hablar con una persona/);

  claude = () => R("¿Presupuesto y fecha?", { servicio: "branding", empresa: "Tamales" });
  await post("Z", "branding para Tamales");
  s = calls.at(-1).system;
  assert.match(s, /Ya te presentaste/);
  assert.doesNotMatch(s, /Este es tu primer mensaje/);

  claude = () => R('Gracias. Pide tu cotización en wealtera.com/quote o escribe "persona".', { presupuesto: "por definir", fecha: "enero" });
  await post("Z", "no sé, para enero");
  assert.equal(lead("Z").etapa, "MQL");
  assert.match(sent.at(-1), /wealtera\.com\/quote/);

  claude = () => R("Claro");
  await post("Z", "¿y qué sigue?");
  assert.match(calls.at(-1).system, /ya le ofreciste la cotización/);
  assert.doesNotMatch(calls.at(-1).system, /Mientras falten datos/);

  await post("Z", "persona");
  assert.match(sent.at(-1), /te contacto/);
  assert.equal(lead("Z").etapa, "SQL");
});

test("preguntas fijas: 'persona' no se ofrece antes de tener los 4 datos", async () => {
  claude = caido;
  for (const [de, textos] of [["ZE", ["hola", "branding", "Tamales", "por definir"]], ["ZI", ["hello", "I need a website", "Tamales", "not sure"]]]) {
    for (const t of textos) {
      await post(de, t);
      assert.doesNotMatch(sent.at(-1), /persona|person|equipo|team/, t);
    }
    await post(de, de === "ZE" ? "enero" : "in january");
    assert.match(sent.at(-1), /wealtera\.com\/quote[\s\S]*"person/);
  }
});

const pausa = (p) => db.prepare("select handoff_until h from convos where phone=?").get(p).h;
const boton = (id) => ({ type: "interactive", text: undefined, interactive: { button_reply: { id, title: "Reactivar a Sandro" } } });

test("sin TEAM_PHONES no se avisa a nadie", () => assert.equal(avisos.length, 0));

test("aviso al equipo y reactivación con el botón", async () => {
  env.TEAM_PHONES = "+52 442 000 0001, 524420000002";
  claude = () => R("hola");
  await post("5215550000001", "hola");
  assert.equal(avisos.length, 0, "sin pase no hay aviso");
  await post("5215550000001", "persona");
  assert.deepEqual(avisos.map((a) => a.to), ["524420000001", "524420000002"]);
  assert.match(avisos[0].interactive.body.text, /Cliente: N\nTeléfono: \+525550000001\nMotivo: Pidió hablar/);
  await post("5215550000001", "sigo aquí");
  assert.equal(avisos.length, 2, "un solo aviso por pase");

  const { id } = avisos[0].interactive.action.buttons[0].reply;
  // Un cliente no puede usar la orden.
  await post("5215559999999", "", boton(id));
  assert(pausa("5215550000001") > Date.now());
  // Meta manda el celular del equipo como 521….
  await post("5214420000001", "", boton(id));
  assert.equal(pausa("5215550000001"), 0);
  assert.match(sent.at(-1), /vuelve a contestar a \+525550000001/);
  claude = () => R("de vuelta");
  await post("5215550000001", "hola?");
  assert.equal(sent.at(-1), "de vuelta");
  await post("5214420000001", "", boton(id));
  assert.match(sent.at(-1), /no está en pausa/);
});

test("aviso desde un teléfono de prueba: va marcado", async () => {
  avisos = [];
  db.prepare("insert into pruebas values(?)").run("5215550000009");
  await post("5215550000009", "persona");
  assert.match(avisos[0].interactive.body.text, /Motivo: PRUEBA · Pidió hablar/);
});

test("órdenes escritas: pausados y activar", async () => {
  avisos = [];
  await post("5215550000003", "", { type: "audio", text: undefined });
  assert.match(avisos[0].interactive.body.text, /Motivo: Mandó un audio/);
  await post("5214420000002", "Pausados");
  assert.match(sent.at(-1), /\+525550000003 \(faltan 120 min\)/);
  await post("5214420000002", "activar 555 000 0003");
  assert.equal(pausa("5215550000003"), 0);
  await post("5215550000003", "persona");
  env.APP_SECRET = "";
  claude = () => R("normal");
  await post("5214420000002", "activar 5550000003");
  env.APP_SECRET = "s";
  assert(pausa("5215550000003") > Date.now(), "sin firma no hay órdenes");
});

test("plantilla y aviso no entregado", async () => {
  avisos = [];
  env.TEAM_TEMPLATE = "sandro_aviso";
  claude = () => R("Gracias", { accion: "humano", servicio: "web", empresa: "Lumen\nMX", presupuesto: "30000", fecha: "enero" });
  await post("5215550000004", "todo junto");
  const [cuerpo, btn] = avisos[0].template.components;
  assert.deepEqual(cuerpo.parameters.map((x) => x.text), ["N", "+525550000004", "Necesita que lo atienda una persona", "servicio: web · empresa: Lumen MX · presupuesto: 30000 · fecha: enero"]);
  await post("5214420000001", "", { type: "button", text: undefined, button: { text: "Reactivar a Sandro", payload: btn.parameters[0].payload } });
  assert.equal(pausa("5215550000004"), 0);

  const raw = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ status: "failed", recipient_id: "5214420000001", errors: [{ code: 131047, title: "Re-engagement message" }] }] } }] }] });
  let p;
  await W.default.fetch(new Request("https://a/webhook", { method: "POST", body: raw, headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", "s").update(raw).digest("hex") } }), env, { waitUntil: (x) => (p = x) });
  await p;
  const h = await (await W.default.fetch(new Request("https://a/health"), env, {})).json();
  assert.match(h.avisos_equipo.ultimo.valor, /131047/);
  assert.equal(h.avisos_equipo.numeros, 2);
  assert(!JSON.stringify(h).includes("442000"), "health es público: sin teléfonos");
});

test("repetir la página del cliente no bloquea la respuesta", () => {
  const ok = (m) => W.mensajeSeguro(m, [{ role: "user", content: "vendo en velasluna.mx, quiero otra tienda" }], "wealtera.com/quote");
  assert(ok("Ya vi que tu tienda es velasluna.mx. ¿Para cuándo la necesitas?"));
  assert(ok("Pide tu cotización en wealtera.com/quote"));
  assert(!ok("Mira otra.mx"));
});

test("preguntas fijas: reconoce tienda, prototipo y empaque como servicio", async () => {
  claude = caido;
  for (const [i, t] of ["quiero rehacer mi tienda", "necesito un prototipo", "busco etiquetas para mi salsa"].entries()) {
    await post("SV" + i, t);
    assert.match(sent.at(-1), /¿Cómo se llama tu empresa/, t);
  }
});

const LLENO = { servicio: "logo", empresa: "Luna", presupuesto: "20 mil", fecha: "marzo" };
const reply = (o) => ({ mensaje: "ok", accion: "seguir", tipo: "cliente", enviar_guia: false, cita: "", servicio: "", empresa: "", presupuesto: "", fecha: "", ...o });
const guiaEnv = { ...env, GUIA_URL: "https://ejemplo.test/guia.pdf", MINIMOS: "branding 1 peso" };
const agEnv = { ...env, AGENDA_URL: "https://script.google.com/x", AGENDA_CLAVE: "c" };
const LIBRES = ["2099-01-05 10:00", "2099-01-05 16:00", "2099-01-06 10:00"];

test("guía: sale como PDF después del mensaje, y las instrucciones cambian al mandarla", async () => {
  docs = [];
  claude = () => reply({ mensaje: "Te mando la guía. ¿Cómo se llama tu marca?", enviar_guia: true, servicio: "logo" });
  await post("G1", "cuánto cuesta un logo?", {}, W, guiaEnv);
  assert.deepEqual(docs, [{ link: "https://ejemplo.test/guia.pdf", filename: "Guía de paquetes · Altera Studio.pdf" }]);
  assert.match(calls.at(-1).system, /mándale la guía de paquetes: pon enviar_guia/);
  assert.match(calls.at(-1).system, /branding 1 peso/);
  claude = () => reply();
  await post("G1", "Luna", {}, W, guiaEnv);
  assert.equal(docs.length, 1);
  assert.match(calls.at(-1).system, /Ya le mandaste la guía/);
});

test("guía: sin GUIA_URL no se manda nada ni se menciona", async () => {
  docs = [];
  claude = () => reply({ enviar_guia: true });
  await post("G2", "precio?");
  assert.equal(docs.length, 0);
  assert.doesNotMatch(calls.at(-1).system, /mándale la guía/);
});

test("guía: con preguntas fijas sale una sola vez", async () => {
  docs = [];
  claude = caido;
  await post("G3", "cuánto cuesta un logo?", {}, W, guiaEnv);
  assert.match(sent.at(-1), /Te mando nuestra guía/);
  await post("G3", "pero cuánto cuesta?", {}, W, guiaEnv);
  assert.match(sent.at(-1), /El costo depende/);
  assert.equal(docs.length, 1);
});

test("agenda: crea la llamada, manda el link y no agenda dos veces", async () => {
  citas = [];
  agenda = (b) => Response.json(b.accion === "libres" ? { libres: LIBRES } : { ok: true, meet: "https://meet.google.com/abc" });
  claude = () => reply({ ...LLENO, cita: LIBRES[1] });
  await post("A1", "el lunes a las 4", {}, W, agEnv);
  assert.match(calls.at(-1).system, /lunes 5 de enero \(2099-01-05\): 10:00, 16:00/);
  assert.match(sent.at(-1), /lunes 5 de enero, 4:00.p\.m\.[\s\S]*meet\.google\.com\/abc/);
  assert.equal(citas.length, 1);
  assert.equal(citas[0].inicio, LIBRES[1]);
  assert.equal(citas[0].clave, "c");
  assert.equal(db.prepare("SELECT etapa FROM leads WHERE phone='A1'").get().etapa, "SQL");
  await post("A1", "gracias", {}, W, agEnv);
  assert.equal(citas.length, 1);
  assert.match(calls.at(-1).system, /ya tiene una agendada/);
});

test("agenda: sin los 4 datos no agenda", async () => {
  citas = [];
  claude = () => reply({ servicio: "logo", cita: LIBRES[0] });
  await post("A2", "el lunes a las 10", {}, W, agEnv);
  assert.equal(citas.length, 0);
});

test("agenda: horario ocupado o inventado ofrece el más cercano", async () => {
  citas = [];
  agenda = (b) => Response.json(b.accion === "libres" ? { libres: LIBRES } : { ocupado: true });
  claude = () => reply({ ...LLENO, cita: LIBRES[2] });
  await post("A3", "el martes a las 10", {}, W, agEnv);
  assert.match(sent.at(-1), /no está disponible.*lunes 5 de enero, 4:00/);
  claude = () => reply({ ...LLENO, cita: "2099-01-05 11:00" });
  await post("A4", "el lunes a las 11", {}, W, agEnv);
  assert.match(sent.at(-1), /lunes 5 de enero, 10:00/);
  assert.equal(citas.length, 1);
});

test("agenda caída: antes de elegir, sin horarios; al agendar, pasa al equipo", async () => {
  agenda = () => new Response("x", { status: 500 });
  claude = () => reply({ ...LLENO, mensaje: "¿Qué día te queda bien?" });
  await post("A5", "todo listo", {}, W, agEnv);
  assert.equal(sent.at(-1), "¿Qué día te queda bien?");
  assert.match(calls.at(-1).system, /no puedes ver los horarios/);
  agenda = (b) => (b.accion === "libres" ? Response.json({ libres: LIBRES }) : new Response("x", { status: 500 }));
  claude = () => reply({ ...LLENO, cita: LIBRES[0] });
  await post("A6", "el lunes a las 10", {}, W, agEnv);
  assert.match(sent.at(-1), /te contacto con una persona/);
  assert.ok(db.prepare("SELECT handoff_until h FROM convos WHERE phone='A6'").get().h > Date.now());
});

test("agenda: un solo lugar por teléfono, y reiniciar no lo libera", async () => {
  citas = [];
  agenda = (b) => Response.json(b.accion === "libres" ? { libres: LIBRES } : { ok: true });
  claude = () => reply({ ...LLENO, cita: LIBRES[0] });
  await post("B1", "el lunes a las 10", {}, W, agEnv);
  await post("B1", "reiniciar sandro", {}, W, agEnv);
  await post("B1", "otra el lunes a las 10", {}, W, agEnv);
  assert.equal(citas.length, 1);
  assert.match(calls.at(-1).system, /ya tiene una agendada/);
});

test("agenda: dos mensajes a la vez no crean dos llamadas", async () => {
  citas = [];
  agenda = async (b) => (await new Promise((r) => setTimeout(r, 30)), Response.json(b.accion === "libres" ? { libres: LIBRES } : { ok: true }));
  claude = () => reply({ ...LLENO, cita: LIBRES[1] });
  await Promise.all([post("B2", "lunes 4", {}, W, agEnv), new Promise((r) => setTimeout(r, 50)).then(() => post("B2", "lunes 4 pm", {}, W, agEnv))]);
  assert.equal(citas.length, 1);
});

test("agenda: límites por cliente, por día y por 24 horas", async () => {
  const fila = (phone, inicio, at) => db.prepare("INSERT INTO citas (phone, inicio, at) VALUES (?, ?, ?)").run(phone, inicio, at);
  agenda = (b) => Response.json(b.accion === "libres" ? { libres: LIBRES } : { ok: true });
  claude = () => reply({ ...LLENO });
  const sistema = async (tel) => (await post(tel, "hola", {}, W, agEnv), calls.at(-1).system);
  db.exec("DELETE FROM citas");
  fila("C1", "2020-01-01 10:00", Date.now()); fila("C1", "2020-01-02 10:00", Date.now());
  assert.match(await sistema("C1"), /no puedes ver los horarios/);
  assert.match(await sistema("C2"), /2099-01-05/);
  db.exec("DELETE FROM citas");
  for (let i = 0; i < 4; i++) fila("D" + i, "2099-01-05 1" + i + ":00", 1);
  const s = await sistema("C3");
  assert.doesNotMatch(s, /\(2099-01-05\)/);
  assert.match(s, /\(2099-01-06\)/);
  db.exec("DELETE FROM citas");
  for (let i = 0; i < 8; i++) fila("E" + i, `2098-01-0${i + 1} 10:00`, Date.now());
  assert.match(await sistema("C4"), /no puedes ver los horarios/);
  db.exec("INSERT INTO pruebas VALUES ('C5')");
  assert.match(await sistema("C5"), /2099-01-05/);
  db.exec("DELETE FROM citas");
});

test("agenda: apagada sin APP_SECRET, y un horario que falla se libera", async () => {
  citas = [];
  claude = () => reply({ ...LLENO, cita: LIBRES[0] });
  await W.handleMessage({ ...agEnv, APP_SECRET: "" }, { id: "sinfirma", from: "F1", type: "text", text: { body: "lunes 10" } }, "N");
  assert.equal(citas.length, 0);
  assert.doesNotMatch(calls.at(-1).system, /Horarios libres/);
  agenda = (b) => Response.json(b.accion === "libres" ? { libres: LIBRES } : { ocupado: true });
  await post("F2", "lunes 10", {}, W, agEnv);
  assert.equal(db.prepare("SELECT count(*) n FROM citas").get().n, 0);
});

test("registro de marca: Sandro sabe que sí se hace", async () => {
  claude = () => reply({ mensaje: "Sí, registramos marcas ante el IMPI. ¿Cuánto piensas invertir?" });
  await post("IMPI1", "¿ustedes registran marcas?");
  assert.match(calls.at(-1).system, /Registro de marca ante el IMPI: sí lo hacemos/);
  // Sin Claude, las preguntas fijas también lo anotan como servicio.
  claude = () => new Response("caído", { status: 500 });
  await post("IMPI2", "¿ustedes registran marcas?");
  assert.match(lead("IMPI2").servicio, /registran marcas/);
});

test("ventas: Sandro sabe recomendar y contestar dudas, sin precios ni descuentos en el texto", async () => {
  claude = () => reply({ mensaje: "¿Qué vendes y en qué etapa está tu marca?" });
  await post("VENTA1", "quiero algo para mi negocio");
  const { system } = calls.at(-1);
  assert.match(system, /Cómo vendes/);
  for (const duda of ["Está caro", "Lo voy a pensar", "Otro me cobra menos", "Ya tengo diseñador", "Ahorita no"]) assert.ok(system.includes(duda), duda);
  const ventas = system.slice(system.indexOf("Cómo vendes (eres"), system.indexOf("Límites (mandan"));
  assert.ok(ventas.length > 500);
  assert.doesNotMatch(ventas, /\$|MXN|USD|\d+ ?%/, "sin montos: el repo es público");
  assert.match(system, /nunca ofrezcas bajar el precio/);
});

test("naming: Sandro sabe que se hace y que tiene costo extra al branding", async () => {
  const dice = "Sí, hacemos naming. Tiene un costo extra al branding porque revisamos la disponibilidad ante el IMPI. ¿Cuánto piensas invertir?";
  claude = () => reply({ mensaje: dice });
  await post("NAM1", "¿también me ayudan con el nombre?");
  assert.match(calls.at(-1).system, /Naming .*costo extra al branding.*IMPI/);
  assert.doesNotMatch(calls.at(-1).system, /Branding: [^\n]*nombre/);
  // Sin Claude, las preguntas fijas lo anotan como servicio, pero no confunden el nombre de la empresa.
  claude = () => new Response("caído", { status: 500 });
  await post("NAM2", "necesito un nombre para mi marca");
  assert.match(lead("NAM2").servicio, /nombre para mi marca/);
  await post("NAM3", "hola, el nombre de mi empresa es Luma");
  assert.ok(!lead("NAM3")?.servicio);
});
