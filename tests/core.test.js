import test from 'node:test';
import assert from 'node:assert/strict';
import { decode, parseSupported, extractBytes } from '../js/obd.js';
import { cleanLines, Elm327 } from '../js/elm327.js';
import { fuelLph, kmPerL, mafFromMap } from '../js/fuel.js';
import { GearLearner } from '../js/gears.js';
import { RpmStats } from '../js/stats.js';
import { advise } from '../js/advise.js';

test('decodifica RPM, velocidad y MAF con y sin espacios', () => {
  assert.equal(decode(['41 0C 1A F8'], '0C'), 1726);
  assert.equal(decode(['410D3C'], '0D'), 60);
  assert.equal(decode(['41 10 01 F4'], '10'), 5);
  assert.equal(decode(['NO DATA'], '10'), null);
  // con encabezados CAN (7E8 06 41 0C ...)
  assert.equal(decode(['7E804410C1AF8'], '0C'), 1726);
});

test('no confunde 41 en posición impar', () => {
  assert.deepEqual(extractBytes(['A410C0FA0'], '41', '0C', 2), null);
});

test('limpia eco y SEARCHING', () => {
  assert.deepEqual(cleanLines('0100\rSEARCHING...\r41 00 BE 3F B8 13\r\r', '0100'), ['41 00 BE 3F B8 13']);
});

test('PIDs soportados', () => {
  const s = parseSupported(['4100BE3FB813'], '00');
  for (const p of ['04', '05', '0B', '0C', '0D', '0F', '10', '11', '20']) assert.ok(s.has(p), p);
  assert.ok(!s.has('02'));
});

test('consumo por MAF (gasolina)', () => {
  const r = fuelLph({ maf: 10 });
  assert.equal(r.method, 'MAF');
  assert.ok(Math.abs(r.lph - 3.309) < 0.01);
  assert.ok(Math.abs(kmPerL(60, r.lph) - 18.13) < 0.05);
  assert.equal(kmPerL(1, 2), null);
});

test('015E tiene prioridad y MAP sirve de respaldo', () => {
  assert.equal(fuelLph({ fuelRate: 2.5, maf: 10 }).lph, 2.5);
  const m = fuelLph({ map: 40, iat: 30, rpm: 2000 }, { displacement: 1.243, ve: 0.85, afr: 14.7, density: 740 });
  assert.equal(m.method, 'MAP');
  const maf = mafFromMap(2000, 40, 30, 1.243, 0.85);
  assert.ok(maf > 6 && maf < 12, String(maf));
});

test('aprende 5 marchas y las reconoce', () => {
  const ratios = [7.2, 12.8, 19.5, 26.5, 33.0];
  const g = new GearLearner(5);
  for (let i = 0; i < 4000; i++) {
    const r = ratios[i % 5] * (1 + (Math.random() - 0.5) * 0.02);
    const rpm = 1200 + Math.random() * 2000;
    g.add((r * rpm) / 1000, rpm);
  }
  assert.equal(g.learned, 5);
  assert.equal(g.gearFor(39, 2000), 3); // 19.5 km/h por 1000 rpm
  assert.equal(g.gearFor(10, 2500), null); // embrague / neutro
  assert.ok(Math.abs(g.rpmInGear(53, 4) - 2000) < 60);
});

test('zona verde alrededor del mejor rango', () => {
  const st = new RpmStats();
  const eff = { 1250: 12, 1500: 15, 1750: 17, 2000: 17.5, 2250: 16.5, 2500: 14, 2750: 12, 3000: 10 };
  for (const [rpm, kml] of Object.entries(eff)) {
    for (let i = 0; i < 60; i++) st.add({ rpm: Number(rpm) + 10, speed: 50, lph: 50 / kml, gear: 4, dt: 1 });
  }
  const z = st.zone(0);
  assert.ok(z.learned);
  assert.equal(z.min, 1750);
  assert.equal(z.max, 2500);
  assert.equal(st.zone(3).learned, false); // sin datos en 3ª
});

test('consejos', () => {
  const g = new GearLearner(5, null, [7.2, 12.8, 19.5, 26.5, 33.0]);
  const zone = { min: 1500, max: 2500 };
  assert.equal(advise({ rpm: 2000, speed: 39, gear: 3, load: 40, throttle: 20 }, zone, g, 5).color, 'green');
  const up = advise({ rpm: 3200, speed: 62, gear: 3, load: 50, throttle: 30 }, zone, g, 5);
  assert.equal(up.shift, 4);
  assert.match(up.msg, /Sube a 4ª/);
  const down = advise({ rpm: 1100, speed: 36, gear: 4, load: 80, throttle: 50 }, zone, g, 5);
  assert.equal(down.shift, 3);
  assert.equal(advise({ rpm: 800, speed: 0 }, zone, g, 5).color, 'idle');
});

test('5ª en carretera: zona aprendida baja no pinta rojo hasta pasar la zona de fábrica', () => {
  // Viaje real del 24-11-2026: zona aprendida de 5ª ~1000–1750 y rojo desde 76 km/h.
  const g = new GearLearner(5, null, [6.2, 11.0, 15.6, 20.7, 25.9]);
  const learned = { min: 1000, max: 1750, learned: true };
  const opts = { redMarginTop: 1200, topMax: 2900 };
  const s = (rpm, speed) => ({ rpm, speed, gear: 5, load: 70, throttle: 25 });
  assert.equal(advise(s(3737, 97), learned, g, 5, opts).color, 'yellow');
  assert.equal(advise(s(4150, 107), learned, g, 5, opts).color, 'red');
  // Sin topMax se comporta como antes.
  assert.equal(advise(s(3737, 97), learned, g, 5, { redMarginTop: 1200 }).color, 'red');
  // En marchas intermedias no cambia nada.
  assert.equal(advise({ rpm: 3200, speed: 50, gear: 3, load: 50, throttle: 30 }, learned, g, 5, opts).color, 'red');
});

import { parseCarScanner } from '../js/import.js';
import { Analyzer } from '../js/analyzer.js';
import { MD201_RATIOS } from '../js/gears.js';

test('si falta la 1ª, numera desde la última marcha', () => {
  const g = new GearLearner(5);
  const ratios = [11.0, 15.6, 20.7, 25.9]; // 2ª a 5ª, como en el viaje a Tongoy
  for (let i = 0; i < 3000; i++) { const rpm = 1500 + Math.random() * 1500; g.add((ratios[i % 4] * rpm) / 1000, rpm); }
  assert.equal(g.learned, 4);
  assert.equal(g.gearFor(51.8, 2000), 5);
  assert.equal(g.gearFor(22, 2000), 2);
  assert.equal(g.ratioOf(1), null);
});

test('preset de la MD201', () => {
  const g = new GearLearner(5, null, MD201_RATIOS);
  assert.equal(g.gearFor(65, 2510), 5);
  assert.equal(g.gearFor(12.4, 2000), 1);
  assert.ok(Math.abs(g.rpmInGear(60, 4) - 2899) < 5);
});

test('importa registro de Car Scanner', () => {
  const csv = [
    '"SECONDS";"PID";"VALUE";"UNITS";',
    '"100.0";"Presión absoluta en el colector de admisión";"11.748";"psi";',
    '"100.1";"Consumo instantáneo de combustible (l/h)";"3.5";"L/h";',
    '"100.2";"Velocidad del vehículo";"60";"km/h";',
    '"100.3";"Revoluciones del motor";"2317";"rpm";',
    '"100.3";"Revoluciones del motor x1000";"2.3";"rpm";',
  ].join('\n');
  const rows = parseCarScanner(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].rpm, 2317);
  assert.equal(rows[0].speed, 60);
  assert.equal(rows[0].lph, 3.5);
  assert.ok(Math.abs(rows[0].map - 81) < 0.1);
  assert.throws(() => parseCarScanner('a,b,c'));
});

test('solo acumula a velocidad pareja', () => {
  const an = new Analyzer(new GearLearner(5, null, MD201_RATIOS));
  // acelerando de 30 a 60 km/h en 3ª: no cuenta
  for (let i = 0; i <= 30; i++) { const v = 30 + i; an.feed({ t: i, speed: v, rpm: (v * 1000) / 15.6, lph: 6 }); }
  assert.equal(an.stats.totalSeconds(), 0);
  // crucero a 65 en 5ª: cuenta
  for (let i = 31; i <= 90; i++) an.feed({ t: i, speed: 65, rpm: 2510, lph: 3.7 });
  assert.ok(an.stats.totalSeconds() > 50);
  // freno motor: no cuenta
  const before = an.stats.totalSeconds();
  for (let i = 91; i <= 100; i++) an.feed({ t: i, speed: 65, rpm: 2510, lph: 0, fuelCut: true });
  assert.equal(an.stats.totalSeconds(), before);
  const sp = an.stats.bySpeed();
  assert.equal(sp[0].band, 60);
  assert.equal(sp[0].gears[0].gear, 5);
});

import { HillDetector, powerAdvice, pedalPct } from '../js/power.js';

test('pedal relativo con la mariposa de la MD201', () => {
  assert.equal(pedalPct(6.7, 6.7, 82), 0);
  assert.equal(pedalPct(82, 6.7, 82), 100);
  assert.ok(Math.abs(pedalPct(44.35, 6.7, 82) - 50) < 0.1);
  assert.equal(pedalPct(null, 6.7, 82), null);
});

test('detecta subida: pedal a fondo y sin ganar velocidad', () => {
  const h = new HillDetector();
  assert.equal(h.update({ t: 0, pedal: 90, accel: -0.2, speed: 60 }), false);
  assert.equal(h.update({ t: 1, pedal: 90, accel: -0.2, speed: 59 }), false);
  assert.equal(h.update({ t: 2.1, pedal: 90, accel: -0.2, speed: 58 }), true);
  // acelerando fuerte en plano (gana velocidad): no es subida
  const h2 = new HillDetector();
  for (let t = 0; t < 5; t++) assert.equal(h2.update({ t, pedal: 95, accel: 1.2, speed: 40 + t * 4 }), false);
  // suelta el pedal: sale del modo
  assert.equal(h.update({ t: 3, pedal: 20, accel: 0, speed: 58 }), false);
});

test('cargado entra antes', () => {
  const h = new HillDetector();
  h.update({ t: 0, pedal: 55, accel: 0.1, speed: 50, loaded: true });
  assert.equal(h.update({ t: 1.1, pedal: 55, accel: 0.1, speed: 50, loaded: true }), true);
  const n = new HillDetector();
  n.update({ t: 0, pedal: 55, accel: 0.1, speed: 50 });
  assert.equal(n.update({ t: 3, pedal: 55, accel: 0.1, speed: 50 }), false);
});

test('consejo de fuerza en la MD201', () => {
  const g = new GearLearner(5, null, MD201_RATIOS);
  // 5ª a 70 km/h ≈ 2700 rpm en subida → bajar a 4ª (≈3380 rpm)
  const a = powerAdvice({ rpm: 2703, speed: 70, gear: 5 }, g, 5);
  assert.equal(a.shift, 4);
  assert.match(a.msg, /Baja a 4ª/);
  // 4ª a 70 ≈ 3380 → bien
  assert.equal(powerAdvice({ rpm: 3380, speed: 70, gear: 4 }, g, 5).color, 'green');
  // cargado: 3200 rpm ya pide bajar
  assert.equal(powerAdvice({ rpm: 3200, speed: 66, gear: 4 }, g, 5, true).shift, 3);
  // no manda a una marcha que pase de 5000 rpm
  const b = powerAdvice({ rpm: 2900, speed: 60, gear: 3 }, g, 5); // 2ª quedaría en ~5450
  assert.match(b.msg, /quedará alto/);
  // pasado de vueltas
  assert.equal(powerAdvice({ rpm: 5800, speed: 64, gear: 2 }, g, 5).shift, 3);
});

import { VEHICLES } from '../js/vehicles.js';

test('Homan: preset parcial (5ª y 6ª) y el resto se aprende', () => {
  const g = new GearLearner(6, null, [28.5, 36.0]); // solo 5ª y 6ª conocidas
  assert.equal(g.gearFor(80, 2220), 6);
  assert.equal(g.gearFor(80, 2807), 5);
  assert.equal(g.ratioOf(4), null);
  // maneja en 3ª y 4ª: aparecen
  for (let i = 0; i < 2000; i++) {
    const r = i % 2 ? 22.5 : 17.5; const rpm = 1300 + Math.random() * 1200;
    g.add((r * rpm) / 1000, rpm);
  }
  g._recompute();
  assert.equal(g.gearFor(45, 2000), 4);
  assert.equal(g.gearFor(35, 2000), 3);
  assert.equal(g.gearFor(80, 2220), 6);
});

test('diésel: solo consumo de la ECU, nunca la fórmula de gasolina', () => {
  assert.equal(fuelLph({ maf: 179 }, { fuel: 'diesel' }), null);
  assert.equal(fuelLph({ fuelRate: 14.4, maf: 179 }, { fuel: 'diesel' }).lph, 14.4);
});

test('importa registro del camión usando la velocidad GPS', () => {
  const csv = [
    '"SECONDS";"PID";"VALUE";"UNITS";"LATITUDE";"LONGTITUDE";',
    '"10.0";"Velocidad (GPS)";"78.0";"km/h";"-31.3";"-71.5";',
    '"10.1";"Velocidad del vehículo";"0";"km/h";"-31.3";"-71.5";',
    '"10.2";"Consumo del combustible del motor";"14.4";"L/h";"-31.3";"-71.5";',
    '"10.3";"Revoluciones del motor";"2164";"rpm";"-31.3";"-71.5";',
  ].join('\n');
  const [r] = parseCarScanner(csv);
  assert.equal(r.speed, 78);
  assert.equal(r.speedSrc, 'GPS');
  assert.equal(r.lph, 14.4);
});

test('consejos del diésel con su zona', () => {
  const V = VEHICLES.homan;
  const g = new GearLearner(6, null, [7.5, 12.5, 17.5, 22.5, 28.5, 36.0]);
  const opts = { lugRpm: V.lugRpm, upMinRpm: V.upMinRpm, idleRpm: V.idleRpm, redMargin: 400 };
  // 5ª a 80 km/h ≈ 2800 rpm: subir a 6ª (≈2220)
  const a = advise({ rpm: 2807, speed: 80, gear: 5, load: 40, throttle: 30 }, V.eco, g, 6, opts);
  assert.equal(a.shift, 6);
  // 6ª a 70 ≈ 1945 rpm: zona verde
  assert.equal(advise({ rpm: 1945, speed: 70, gear: 6, load: 50, throttle: 40 }, V.ecoTop, g, 6, opts).color, 'green');
  // subida: 6ª a 1500 rpm → bajar a 5ª (≈1900)
  const p = powerAdvice({ rpm: 1500, speed: 54, gear: 6 }, g, 6, false, V.power);
  assert.equal(p.shift, 5);
});

test('Homan: 6 marchas de la caja WLY6T40 calzan con lo medido', () => {
  const g = new GearLearner(6, null, VEHICLES.homan.gearRatios);
  assert.equal(g.gearFor(80, 2807), 5); // medido: 28.5 km/h por 1000 rpm
  assert.equal(g.gearFor(78, 2164), 6); // medido: 36.0
  assert.equal(g.gearFor(20, 2360), 2);
  // subida en 6ª a 1700 rpm: bajar a 5ª (≈2150 rpm)
  assert.equal(powerAdvice({ rpm: 1700, speed: 61, gear: 6 }, g, 6, false, VEHICLES.homan.power).shift, 5);
  // cargado, 5ª a 1950: bajar a 4ª (≈2610)
  assert.equal(powerAdvice({ rpm: 1950, speed: 55.5, gear: 5 }, g, 6, true, VEHICLES.homan.power).shift, 4);
});

import { parseMulti } from '../js/obd.js';
import { RpmStats as RS2 } from '../js/stats.js';

test('lee varias PIDs en una consulta (CAN, varias tramas)', () => {
  const lines = ['00C', '0:410C3D5A0D64', '1:0B5511460302', '2:00000000000000'];
  const v = parseMulti(lines, ['0C', '0D', '0B', '11', '03']);
  assert.equal(v['0C'], 3926.5);
  assert.equal(v['0D'], 100);
  assert.equal(v['0B'], 85);
  assert.ok(Math.abs(v['11'] - 27.45) < 0.01);
  assert.equal(v['03'], 2);
  // una sola trama
  assert.deepEqual(parseMulti(['410C1AF80D3C'], ['0C', '0D']), { '0C': 1726, '0D': 60 });
  // no soportado
  assert.deepEqual(parseMulti(['NO DATA'], ['0C', '0D']), {});
});

test('no aprende una zona de un viaje solo de carretera', () => {
  // como el viaje del 21-11: todo en 5ª entre 3000 y 4250 rpm, ~10 km/L parejo
  const st = new RS2();
  const eff = { 3000: 10.5, 3250: 9.9, 3500: 10.5, 3750: 10.0, 4000: 10.2 };
  for (const [rpm, kml] of Object.entries(eff)) for (let i = 0; i < 120; i++) st.add({ rpm: +rpm + 10, speed: 100, lph: 100 / kml, gear: 5, dt: 1 });
  const z = st.zone(5, 0.9, { min: 1500, max: 2900 });
  assert.equal(z.learned, false);
  assert.equal(z.min, 1500);
  assert.equal(z.max, 2900);
  // estrecho
  const st2 = new RS2();
  for (const rpm of [3500, 3750, 4000, 4250]) for (let i = 0; i < 60; i++) st2.add({ rpm: rpm + 10, speed: 100, lph: rpm / 300, gear: 5, dt: 1 });
  assert.equal(st2.zone(5, 0.9, { min: 1500, max: 2900 }).reason, 'rango');
});

import { newTank, addDriving, registerFill, undoFill, suggestedFactor } from '../js/tank.js';

test('tanque lleno a tanque lleno: km/L real y factor', () => {
  const t = newTank();
  assert.equal(registerFill(t, { full: true, odo: 10000 }).type, 'start');
  addDriving(t, 65, 6.25); // viaje 1: la app estimó 6.25 L
  addDriving(t, 75, 6.36);
  // carga parcial en el camino (no hasta el corte)
  assert.equal(registerFill(t, { liters: 5, full: false }).pendingL, 5);
  const r = registerFill(t, { liters: 8.0, odo: 10140, full: true });
  assert.equal(r.type, 'full');
  assert.equal(r.km, 140);
  assert.equal(r.liters, 13);
  assert.equal(r.realKmL, 10.77);
  assert.equal(r.factor, Math.round((13 / 12.61) * 1000) / 1000);
  assert.deepEqual(r.warnings, []);
  assert.ok(t.period && t.period.km === 0); // empieza el siguiente período
  assert.equal(suggestedFactor(t.history).factor, r.factor);
});

test('tanque: tramos sin la app y deshacer', () => {
  const t = newTank();
  registerFill(t, { full: true, odo: 5000 });
  addDriving(t, 80, 8); // la app midió 80 de 100 km
  const r = registerFill(t, { liters: 11, odo: 5100, full: true });
  assert.equal(r.km, 100);
  assert.equal(r.coverage, 0.8);
  assert.ok(r.warnings.includes('cobertura'));
  assert.equal(r.factor, 1.1); // 11 / (8 / 0.8)
  assert.equal(suggestedFactor(t.history), null); // no confiable
  assert.ok(undoFill(t));
  assert.equal(t.history.length, 0);
  assert.equal(t.period.km, 80);
  // corto
  const t2 = newTank();
  registerFill(t2, { full: true });
  addDriving(t2, 20, 2);
  assert.ok(registerFill(t2, { liters: 2, full: true }).warnings.includes('corto'));
});

test('mantiene la marcha con un desfase breve de la velocidad', () => {
  const an = new Analyzer(new GearLearner(5, null, MD201_RATIOS));
  // 3ª a 31 km/h ≈ 1990 rpm
  assert.equal(an.feed({ t: 0, speed: 31, rpm: 1990, lph: 2 }).gear, 3);
  // acelerando: RPM ya subió pero la velocidad leída es la de antes (10 % de desfase)
  assert.equal(an.feed({ t: 0.4, speed: 31, rpm: 2200, lph: 3 }).gear, 3);
  // embrague pisado: RPM cae al ralentí → sin marcha
  assert.equal(an.feed({ t: 0.8, speed: 31, rpm: 850, lph: 1 }).gear, null);
  // pasados 2 s sin calzar, ya no se mantiene
  an.feed({ t: 1, speed: 31, rpm: 1990, lph: 2 });
  assert.equal(an.feed({ t: 3.5, speed: 31, rpm: 2250, lph: 3 }).gear, null);
});

test('zona de 5ª: amplía el mejor rango cuando queda angosto', () => {
  const st = new RS2();
  // como los viajes de la MD201: más lento (menos rpm) rinde más
  const eff = { 2000: 14.5, 2250: 13.0, 2500: 12.7, 2750: 12.3, 3000: 12.3, 3250: 10.8, 3500: 10.8, 3750: 10.1, 4000: 10.5 };
  for (const [rpm, kml] of Object.entries(eff)) for (let i = 0; i < 60; i++) st.add({ rpm: +rpm + 10, speed: 60, lph: 60 / kml, gear: 5, dt: 1 });
  const z = st.zone(5, 0.9, { min: 1500, max: 2900 });
  assert.equal(z.learned, true);
  assert.equal(z.min, 2000);
  assert.equal(z.max, 2500);
});

import { fillGap, gapStep } from '../js/fuel.js';

test('corte de conexión andando: rellena km y litros con el promedio', () => {
  // Viaje real del 24-11-2026: 65 s sin datos entre 94 y 100 km/h.
  const g = fillGap({ speed: 94, lph: 9, rawLph: 9 }, { speed: 100, lph: 9.4, rawLph: 9.4 }, 65.66);
  assert.ok(Math.abs(g.km - 1.769) < 0.01);
  assert.ok(Math.abs(g.l - 0.168) < 0.01);
  assert.ok(Math.abs(g.rawL - 0.168) < 0.01);
  // No rellena: corte corto (se cuenta normal), muy largo, detenido o sin lectura previa.
  assert.equal(fillGap({ speed: 94, lph: 9 }, { speed: 100, lph: 9 }, 3), null);
  assert.equal(fillGap({ speed: 94, lph: 9 }, { speed: 100, lph: 9 }, 400), null);
  assert.equal(fillGap({ speed: 0, lph: 0.9 }, { speed: 100, lph: 9 }, 60), null);
  assert.equal(fillGap(null, { speed: 100, lph: 9 }, 60), null);
});

test('corte al reconectar: si la primera lectura llega sin velocidad, rellena con la siguiente', () => {
  // Viaje real del 04-12-2026: 79 s sin datos a ~45 km/h; al volver, la primera lectura no traía velocidad.
  const prev = { speed: 45, lph: 4, rawLph: 4 };
  let st = gapStep(prev, null, { speed: null, lph: 4.2, rawLph: 4.2 }, 79);
  assert.equal(st.gap, null);
  assert.deepEqual(st.pend, { prev, dt: 79 });
  st = gapStep({ speed: null }, st.pend, { speed: null, lph: 4.2, rawLph: 4.2 }, 0.4);
  assert.equal(st.gap, null);
  st = gapStep({ speed: null }, st.pend, { speed: 47, lph: 4.4, rawLph: 4.4 }, 0.4);
  assert.equal(st.pend, null);
  assert.ok(Math.abs(st.dt - 79.4) < 0.01);
  assert.ok(Math.abs(st.gap.km - (46 * 79.4) / 3600) < 0.001);
  // Sin corte, o con un corte normal, sigue igual que antes.
  assert.deepEqual(gapStep(prev, null, { speed: 46, lph: 4 }, 0.4), { gap: null, dt: 0, pend: null });
  assert.ok(gapStep(prev, null, { speed: 47, lph: 4, rawLph: 4 }, 60).gap.km > 0);
  // Detenido antes del corte: no se rellena ni se queda esperando.
  assert.equal(gapStep({ speed: 0, lph: 0.9 }, null, { speed: null }, 60).pend, null);
  // Si la velocidad no vuelve en 3 min, se olvida.
  assert.equal(gapStep(prev, { prev, dt: 179 }, { speed: null }, 2).pend, null);
});

test('tramos: se cortan solo en paradas con el motor apagado y calculan el costo', async () => {
  const { newLegs, legAdd, legResume, legCost, legsByDay, pricePerLiter, STOP_MS } = await import('../js/legs.js');
  const L = newLegs();
  const t0 = new Date('2026-11-25T09:00:00').getTime();
  // Primer tramo: 4 km, 0.3 L. Semáforo de 1 min con el motor andando: sigue el mismo tramo.
  legAdd(L, 4, 0.3, t0);
  legAdd(L, 0, 0.01, t0 + 60_000);
  assert.equal(legResume(L, t0 + 61_000, 1300), null);
  // Parada de venta: 15 min con el motor apagado → el tramo se cierra con el precio de ese momento.
  const done = legResume(L, t0 + 60_000 + 15 * 60_000, 1300);
  assert.equal(done.km, 4);
  assert.equal(done.price, 1300);
  assert.equal(legCost(done.l, done.price), 403); // 0.31 L × $1300
  assert.equal(L.cur, null);
  // Mover el auto unos metros no cuenta como tramo.
  legAdd(L, 0.05, 0.01, t0 + 20 * 60_000);
  assert.equal(legResume(L, t0 + 20 * 60_000 + STOP_MS + 1, 1300), null);
  assert.equal(L.list.length, 1);
  // Precio por litro desde la boleta; sin precio no hay costo.
  assert.equal(pricePerLiter(42000, 32.5), 1292);
  assert.equal(pricePerLiter(42000, ''), null);
  assert.equal(legCost(1, null), null);
  // Totales del día.
  legAdd(L, 6, 0.5, t0 + 30 * 60_000);
  legResume(L, t0 + 60 * 60_000, 1300);
  const [day] = legsByDay(L.list);
  assert.equal(day.legs.length, 2);
  assert.equal(day.km, 10);
});

// Adaptador de mentira: contesta cada comando con lo que diga `answers` (o OK).
function fakeElm(answers) {
  const t = { onData: null, async write(s) { const c = s.trim(); setTimeout(() => t.onData(`${answers[c] ?? 'OK'}\r\r>`), 1); } };
  return new Elm327(t);
}

test('inicio del adaptador: solo vale si la camioneta contesta 4100 (no una respuesta corrida)', async () => {
  await assert.doesNotReject(fakeElm({ ATZ: 'ELM327 v1.5', '0100': 'SEARCHING...\r41 00 BE 3E B8 01' }).init());
  await assert.rejects(fakeElm({ '0100': 'NO DATA' }).init(), /contacto/);
  await assert.rejects(fakeElm({ '0100': 'OK' }).init(), /contacto/); // respuesta atrasada de otro comando
});
