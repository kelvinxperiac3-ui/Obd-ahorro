import test from 'node:test';
import assert from 'node:assert/strict';
import { historyCsv, eventRow, keepSince, HIST_HEAD, HIST_COLS, KEEP_DAYS } from '../js/history.js';

test('historial: junta los trozos en orden de hora con encabezado', () => {
  const a = { t: 2000, rows: [['md201', '2026-12-04T10:00:02.000Z', 1500]] };
  const b = { t: 1000, rows: [['md201', '2026-12-04T10:00:01.000Z', 1400]] };
  const lines = historyCsv([a, b]).split('\n');
  assert.equal(lines[0], HIST_HEAD);
  assert.equal(lines[1], 'md201,2026-12-04T10:00:01.000Z,1400');
  assert.equal(lines[2], 'md201,2026-12-04T10:00:02.000Z,1500');
});

test('historial: fila de evento con todas las columnas y sin comas en el texto', () => {
  const r = eventRow('homan', 'carga 30,5 L\ncompleta', new Date('2026-12-04T12:00:00Z'));
  assert.equal(r.length, HIST_COLS);
  assert.equal(r[0], 'homan');
  assert.equal(r[1], '2026-12-04T12:00:00.000Z');
  assert.equal(r[HIST_COLS - 1], 'carga 30 5 L completa');
  assert.equal(r.join(',').split(',').length, HIST_COLS);
});

test('historial: se guardan los últimos 30 días', () => {
  const now = Date.parse('2026-12-31T00:00:00Z');
  assert.equal(KEEP_DAYS, 30);
  assert.equal(new Date(keepSince(now)).toISOString(), '2026-12-01T00:00:00.000Z');
});
