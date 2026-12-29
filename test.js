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
  claude = () => {
    throw 0;
  },
  csv = "";
globalThis.fetch = async (u, o = {}) => {
  u = String(u);
  if (u.includes("graph.facebook")) {
    const b = JSON.parse(o.body);
    if (b.type === "text") sent.push(b.text.body);
    if (b.type === "interactive" || b.type === "template") avisos.push(b);
    return new Response("{}");
  }
  if (u.includes("docs.google")) return new Response(csv);
  if (u.includes("/v1/models")) return new Response("{}", { status: 200 });
  const b = JSON.parse(o.body);
  calls.push(b);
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
const post = async (from, text, extra = {}) => {
  const m = { id: "m" + ++n, from, type: "text", text: { body: text }, ...extra };
  const raw = JSON.stringify({
    entry: [
      { changes: [{ value: { metadata: { phone_number_id: "1" }, contacts: [{ wa_id: from, profile: { name: "N" } }], messages: [m] } }] },
    ],
  });
  let p;
  const r = await W.default.fetch(
    new Request("https://a/webhook", {
      method: "POST",
      body: raw,
      headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", "s").update(raw).digest("hex") },
    }),
    env,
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
  k = calls.length;
  await post("A", "ok");
  assert.equal(calls.length, k);
  assert.equal(sent.length, 3);
});

test("conversación larga: v2 fallaba", async () => {
  claude = () => R("ok");
  for (let i = 0; i < 18; i++) await post("B", "m " + i);
  assert.equal(sent.length, 21);
  assert(sent.slice(3).every((x) => x === "ok"));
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
  assert.equal(h.version, 3.2);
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
  claude = () => R("Gracias", { servicio: "web", empresa: "Lumen\nMX", presupuesto: "30000", fecha: "enero" });
  await post("5215550000004", "todo junto");
  const [cuerpo, btn] = avisos[0].template.components;
  assert.deepEqual(cuerpo.parameters.map((x) => x.text), ["N", "+525550000004", "Ya dio los 4 datos", "servicio: web · empresa: Lumen MX · presupuesto: 30000 · fecha: enero"]);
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
