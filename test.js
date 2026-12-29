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
  assert.equal(h.version, 3.1);
  assert.equal(h.claude, "clave válida");
  assert.equal(h.memory, "d1");
});

const webhook = (e, headers = {}, raw = "{}") =>
  W.default.fetch(new Request("https://a/webhook", { method: "POST", headers, body: raw }), e, { waitUntil() {} });
const firma = (secreto, raw = "{}") => ({ "x-hub-signature-256": "sha256=" + createHmac("sha256", secreto).update(raw).digest("hex") });

test("sin APP_SECRET rechaza todo y /health lo avisa", async (t) => {
  t.mock.method(console, "error", () => {});
  const { APP_SECRET, ...sin } = env;
  assert.equal((await webhook(sin)).status, 503);
  assert.equal((await webhook(sin, firma("s"))).status, 503);
  const h = await (await W.default.fetch(new Request("https://a/health"), sin, {})).json();
  assert.equal(h.ok, false);
  assert(h.missing.includes("APP_SECRET"));
});

test("con APP_SECRET solo acepta la firma correcta", async () => {
  assert.equal((await webhook(env, firma("s"))).status, 200);
  assert.equal((await webhook(env)).status, 401);
  assert.equal((await webhook(env, firma("otra"))).status, 401);
  assert.equal((await webhook(env, firma("s", "otro cuerpo"))).status, 401);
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
