import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "./src/index.js";

// D1 simulado sobre SQLite
function fakeD1() {
  const db = new DatabaseSync(":memory:");
  return {
    async batch(stmts) { for (const s of stmts) await s.run(); },
    prepare(sql) {
      let args = [];
      const stmt = { get: (...a) => db.prepare(sql).get(...a), run: (...a) => db.prepare(sql).run(...a) }; // preparación diferida, como D1
      const api = {
        bind(...a) { args = a; return api; },
        async first() { return stmt.get(...args) ?? null; },
        async run() { const r = stmt.run(...args); return { meta: { changes: r.changes } }; },
      };
      return api;
    },
  };
}

const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const b = JSON.parse(opts.body);
  if (b.type === "text") sent.push(b);
  return new Response("{}", { status: 200 });
};

const env = { VERIFY_TOKEN: "vt", WHATSAPP_TOKEN: "x", PHONE_NUMBER_ID: "123", APP_SECRET: "sec", DB: fakeD1() };
async function call(req) {
  const pending = [];
  const res = await worker.fetch(req, env, { waitUntil: (p) => pending.push(p) });
  await Promise.all(pending);
  return res;
}
const signed = (obj) => {
  const body = JSON.stringify(obj);
  return new Request("https://x/webhook", { method: "POST", body, headers: { "x-hub-signature-256": "sha256=" + createHmac("sha256", "sec").update(body).digest("hex") } });
};
const msg = (id, body) => ({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "123" }, messages: [{ id, from: "5214420000000", type: "text", text: { body } }] } }] }] });

test("verificación del webhook y salud", async () => {
  assert.equal(await (await call(new Request("https://x/webhook?hub.mode=subscribe&hub.verify_token=vt&hub.challenge=42"))).text(), "42");
  assert.equal((await call(new Request("https://x/webhook?hub.mode=subscribe&hub.verify_token=no&hub.challenge=42"))).status, 403);
  const h = await (await call(new Request("https://x/health"))).json();
  assert.equal(h.ok, true); assert.equal(h.memory, "d1");
});

test("rechaza firmas falsas", async () => {
  const r = await call(new Request("https://x/webhook", { method: "POST", body: "{}", headers: { "x-hub-signature-256": "sha256=00" } }));
  assert.equal(r.status, 401);
});

test("flujo: primer contacto, cotización, duplicado, humano y silencio", async () => {
  await call(signed(msg("a1", "Buenas tardes")));
  assert.match(sent.at(-1).text.body, /formulario/);
  await call(signed(msg("a2", "¿cuánto cuesta un branding?")));
  assert.match(sent.at(-1).text.body, /cotización precisa/);
  await call(signed(msg("a2", "¿cuánto cuesta un branding?"))); // reintento de Meta
  assert.equal(sent.length, 2);
  await call(signed(msg("a3", "asdfgh"))); // no entiende -> humano
  assert.match(sent.at(-1).text.body, /persona del equipo/);
  await call(signed(msg("a4", "hola?")));
  assert.equal(sent.length, 3, "tras pasar a humano el bot se calla");
  const row = await env.DB.prepare("SELECT turns, handoff_until FROM convos WHERE phone = ?").bind("5214420000000").first();
  assert.equal(JSON.parse(row.turns).length, 6);
  assert.ok(row.handoff_until > Date.now());
});
