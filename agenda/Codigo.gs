// Agenda de Sandro · Google Apps Script
// Se instala en la cuenta dueña del calendario. Sandro le pide horarios libres y crea las llamadas.
// Pasos de instalación: README.md, sección "Agenda".

const HORARIO = {
  dias: [1, 2, 3, 4, 5],     // 1 = lunes … 7 = domingo
  desde: "10:00", hasta: "18:00",
  duracion: 30,              // minutos por llamada
  anticipacion: 4,           // horas mínimas entre ahora y la llamada
  diasAdelante: 14           // hasta cuántos días adelante se puede agendar
};
const ZONA = "America/Mexico_City";
const CALENDARIO = "primary";

// Ejecútala una vez: pide los permisos y muestra la clave en el registro.
function instalar() {
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty("CLAVE")) p.setProperty("CLAVE", Utilities.getUuid() + Utilities.getUuid());
  console.log("AGENDA_CLAVE: " + p.getProperty("CLAVE"));
  console.log("Horarios libres: " + libres().length);
}

function doPost(e) {
  const responder = (o) => ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
  try {
    const b = JSON.parse(e.postData.contents);
    const clave = PropertiesService.getScriptProperties().getProperty("CLAVE");
    if (!clave || b.clave !== clave) return responder({ error: "clave" });
    if (b.accion === "libres") return responder({ libres: libres() });
    if (b.accion === "agendar") return responder(agendar(b));
    return responder({ error: "accion" });
  } catch (err) {
    console.error(err);
    return responder({ error: "interno" });
  }
}

// Horas en formato "2026-12-31 16:00", siempre en la zona del estudio.
const texto = (d) => Utilities.formatDate(d, ZONA, "yyyy-MM-dd HH:mm");
const fecha = (s) => Utilities.parseDate(s, ZONA, "yyyy-MM-dd HH:mm");

function libres() {
  const ahora = Date.now(), min = 60000, dia = 1440 * min;
  const fin = new Date(ahora + HORARIO.diasAdelante * dia);
  const r = Calendar.Freebusy.query({ timeMin: new Date(ahora).toISOString(), timeMax: new Date(fin.getTime() + dia).toISOString(), timeZone: ZONA, items: [{ id: CALENDARIO }] });
  const cal = r.calendars[CALENDARIO];
  if (!cal || (cal.errors && cal.errors.length)) throw new Error("No pude leer el calendario");
  const ocupado = cal.busy.map((x) => [new Date(x.start).getTime(), new Date(x.end).getTime()]);
  const out = [];
  for (let i = 0; i <= HORARIO.diasAdelante; i++) {
    const d = new Date(ahora + i * dia);
    if (HORARIO.dias.indexOf(Number(Utilities.formatDate(d, ZONA, "u"))) < 0) continue;
    const hoy = Utilities.formatDate(d, ZONA, "yyyy-MM-dd");
    const cierre = fecha(hoy + " " + HORARIO.hasta).getTime();
    for (let t = fecha(hoy + " " + HORARIO.desde).getTime(); t + HORARIO.duracion * min <= cierre; t += HORARIO.duracion * min) {
      const f = t + HORARIO.duracion * min;
      if (t >= ahora + HORARIO.anticipacion * 60 * min && !ocupado.some((o) => t < o[1] && f > o[0])) out.push(texto(new Date(t)));
    }
  }
  return out;
}

function agendar(b) {
  // Un solo turno a la vez: dos clientes no pueden quedarse con el mismo horario.
  const lock = LockService.getScriptLock();
  lock.waitLock(5000);
  try {
    if (libres().indexOf(b.inicio) < 0) return { ocupado: true };
    const ini = fecha(b.inicio);
    const ev = Calendar.Events.insert({
      summary: String(b.titulo || "Discovery Call").slice(0, 200),
      description: String(b.descripcion || "").slice(0, 2000),
      start: { dateTime: ini.toISOString(), timeZone: ZONA },
      end: { dateTime: new Date(ini.getTime() + HORARIO.duracion * 60000).toISOString(), timeZone: ZONA },
      conferenceData: { createRequest: { requestId: Utilities.getUuid(), conferenceSolutionKey: { type: "hangoutsMeet" } } }
    }, CALENDARIO, { conferenceDataVersion: 1 });
    return { ok: true, meet: ev.hangoutLink || "" };
  } finally {
    lock.releaseLock();
  }
}
