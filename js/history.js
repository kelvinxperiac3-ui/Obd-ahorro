// Historial de viajes: cada lectura queda guardada en el teléfono (IndexedDB), aunque se
// cierre la app, para exportar después todos los viajes de los últimos días y revisar si
// el consumo calculado cuadra con las cargas reales.
export const HIST_HEAD = 'vehiculo,hora,rpm,kmh,maf_gs,map_kpa,temp_adm,pedal_bruto,pedal,carga,sist_comb,l_h,l_h_sin_factor,km_l,marcha,color,modo_fuerza,fuente_velocidad,evento';
export const HIST_COLS = HIST_HEAD.split(',').length;
export const KEEP_DAYS = 30;
const DB = 'obd-historial';
const STORE = 'trozos';
const FLUSH_ROWS = 150; // ~1 minuto de lecturas: es lo máximo que se pierde si Android cierra la app

let buf = [];
let dbp = null;

function openDb() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 't' }).createIndex('t', 't');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    dbp.catch(() => { dbp = null; });
  }
  return dbp;
}

/** Fila de evento (carga de combustible, corte…): solo vehículo, hora y texto. */
export function eventRow(vehicleId, text, date = new Date()) {
  const row = new Array(HIST_COLS).fill('');
  row[0] = vehicleId;
  row[1] = date.toISOString();
  row[HIST_COLS - 1] = String(text).replace(/[,\n\r]/g, ' ');
  return row;
}

/** Junta los trozos guardados en un CSV ordenado por hora. */
export function historyCsv(chunks) {
  const rows = chunks.slice().sort((a, b) => a.t - b.t).flatMap((c) => c.rows);
  return [HIST_HEAD, ...rows.map((r) => r.join(','))].join('\n');
}

/** Hora (ms) desde la que se guardan los datos; lo anterior se borra. */
export function keepSince(now = Date.now()) {
  return now - KEEP_DAYS * 24 * 3600 * 1000;
}

export function histAdd(row) {
  buf.push(row);
  if (buf.length >= FLUSH_ROWS) histFlush();
}

/** Guarda en el teléfono lo que está en memoria. */
export async function histFlush() {
  if (!buf.length || typeof indexedDB === 'undefined') return;
  const rows = buf;
  buf = [];
  // La clave es la hora de la primera fila (+ un número al azar por si coinciden).
  const t = Date.parse(rows[0][1]) + Math.random();
  try {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ t, rows });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    buf = rows.concat(buf); // se reintenta en el próximo guardado
  }
}

/** Todos los trozos guardados (y borra los de más de KEEP_DAYS días). */
export async function histAll() {
  await histFlush();
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const st = tx.objectStore(STORE);
    st.delete(IDBKeyRange.upperBound(keepSince()));
    const req = st.getAll();
    req.onsuccess = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
  });
}
