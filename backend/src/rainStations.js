// ============================================================================
// BASES PLUVIOMÉTRICAS COMPARTILHADAS (Módulo 7)
// A chuva (mm, turnos, temperaturas) fica gravada uma vez na base (estação do INMET ou
// pluviômetro do canteiro). Cada obra aponta para uma base a partir de uma data (vigência).
// A tabela `pluviometry` continua sendo o registro de cada obra: guarda o que é da obra
// (situação, impacto, horas perdidas, observações) e recebe uma cópia da chuva da base, para
// que RDO, painel, relatórios e fechamento do mês continuem lendo o mesmo lugar.
//   station_id      = base de onde a chuva veio
//   local_override  = 1 quando a obra mediu outro valor no canteiro (vale só para ela)
//   manual_fields   = 1 quando a situação do dia foi preenchida à mão (não é recalculada)
// ============================================================================

const SINCE_START = '0000-01-01';

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round1 = (v) => Math.round(num(v) * 10) / 10;
const optNum = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const sameNum = (a, b) => (a === null || a === undefined ? null : round1(a)) === (b === null || b === undefined ? null : round1(b));

// ----------------------------------------------------------------------------
// Esquema e migração
// ----------------------------------------------------------------------------
function ensureRainStationTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS rain_stations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      code TEXT,
      kind TEXT NOT NULL DEFAULT 'INMET',
      city TEXT,
      owner_project_id INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS rain_station_readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      station_id INTEGER NOT NULL,
      record_date TEXT NOT NULL,
      rainfall_mm REAL DEFAULT 0,
      morning_mm REAL DEFAULT 0,
      afternoon_mm REAL DEFAULT 0,
      night_mm REAL DEFAULT 0,
      temperature_min REAL,
      temperature_max REAL,
      source TEXT,
      user_id INTEGER,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (station_id, record_date),
      FOREIGN KEY (station_id) REFERENCES rain_stations(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS project_rain_stations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      station_id INTEGER NOT NULL,
      valid_from TEXT NOT NULL DEFAULT '${SINCE_START}',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (project_id, valid_from),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (station_id) REFERENCES rain_stations(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS app_migrations (
      key TEXT PRIMARY KEY,
      ran_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
  `);
  const cols = db.prepare("PRAGMA table_info('pluviometry')").all().map((c) => c.name);
  const additions = [
    ['station_id', 'INTEGER'],
    ['local_override', 'INTEGER DEFAULT 0'],
    ['manual_fields', 'INTEGER DEFAULT 0']
  ];
  for (const [colName, colDef] of additions) {
    if (!cols.includes(colName)) db.exec(`ALTER TABLE pluviometry ADD COLUMN ${colName} ${colDef};`);
  }
}

const stationCodeFrom = (name) => {
  const m = String(name || '').toUpperCase().match(/\b([A-Z]\d{3})\b/);
  return m ? m[1] : null;
};

// Uma vez só: leva para as bases a chuva que já está nas obras, sem mudar nenhum número.
// - Registros que vieram de CSV do INMET: vão para uma base com o nome da estação, e a obra fica
//   vinculada a ela (desde o início). Se a obra também tem dias lançados à mão, eles viram ajuste local.
// - Obra só com lançamentos à mão: ganha a base "Pluviômetro da obra" com esses dias.
function migratePluviometryToStations(db) {
  const KEY = 'pluviometry_rain_stations_v1';
  if (db.prepare('SELECT 1 FROM app_migrations WHERE key = ?').get(KEY)) return;

  db.exec('BEGIN');
  try {
    const rows = db.prepare('SELECT pl.*, p.code AS project_code, p.name AS project_name FROM pluviometry pl JOIN projects p ON p.id = pl.project_id ORDER BY pl.record_date, pl.id').all();
    const isImported = (r) => /^Importado via CSV/i.test(String(r.notes || ''));
    const byProject = new Map();
    for (const r of rows) {
      if (!byProject.has(r.project_id)) byProject.set(r.project_id, []);
      byProject.get(r.project_id).push(r);
    }

    const stationByName = new Map();
    const getOrCreateStation = (name, kind, ownerProjectId) => {
      const key = `${kind}|${name}|${ownerProjectId || ''}`;
      if (stationByName.has(key)) return stationByName.get(key);
      const info = db
        .prepare('INSERT INTO rain_stations (name, code, kind, owner_project_id) VALUES (?, ?, ?, ?)')
        .run(name, kind === 'INMET' ? stationCodeFrom(name) : null, kind, ownerProjectId || null);
      const id = Number(info.lastInsertRowid);
      stationByName.set(key, id);
      return id;
    };
    const upsertReading = db.prepare(`
      INSERT INTO rain_station_readings (station_id, record_date, rainfall_mm, morning_mm, afternoon_mm, night_mm, temperature_min, temperature_max, source, user_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (station_id, record_date) DO NOTHING
    `);
    const getReading = db.prepare('SELECT * FROM rain_station_readings WHERE station_id = ? AND record_date = ?');
    const link = db.prepare('INSERT OR IGNORE INTO project_rain_stations (project_id, station_id, valid_from) VALUES (?, ?, ?)');
    const mark = db.prepare('UPDATE pluviometry SET station_id = ?, local_override = ?, manual_fields = ? WHERE id = ?');

    for (const [pid, list] of byProject) {
      const imported = list.filter(isImported);
      let stationId;
      let kind;
      if (imported.length) {
        // Estação com mais dias importados nesta obra
        const counts = new Map();
        for (const r of imported) {
          const n = String(r.station_name || 'INMET').trim() || 'INMET';
          counts.set(n, (counts.get(n) || 0) + 1);
        }
        const name = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
        stationId = getOrCreateStation(name, 'INMET', null);
        kind = 'INMET';
      } else {
        const p = list[0];
        stationId = getOrCreateStation(`Pluviômetro da obra ${p.project_code || p.project_name || pid}`, 'OBRA', pid);
        kind = 'OBRA';
      }
      link.run(pid, stationId, SINCE_START);

      for (const r of list) {
        const fromBase = kind === 'OBRA' || isImported(r);
        if (fromBase) {
          upsertReading.run(stationId, r.record_date, num(r.rainfall_mm), num(r.morning_mm), num(r.afternoon_mm), num(r.night_mm), optNum(r.temperature_min), optNum(r.temperature_max), r.station_name || null, r.user_id || null);
          const reading = getReading.get(stationId, r.record_date);
          const equal = reading && sameNum(reading.rainfall_mm, r.rainfall_mm) && sameNum(reading.morning_mm, r.morning_mm) && sameNum(reading.afternoon_mm, r.afternoon_mm) && sameNum(reading.night_mm, r.night_mm);
          mark.run(stationId, equal ? 0 : 1, isImported(r) ? 0 : 1, r.id);
        } else {
          // Lançado à mão numa obra que usa estação do INMET: vira ajuste local, com o valor de hoje
          mark.run(stationId, 1, 1, r.id);
        }
      }
    }
    db.prepare('INSERT INTO app_migrations (key) VALUES (?)').run(KEY);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// ----------------------------------------------------------------------------
// Regras de sincronização base -> obra
// ----------------------------------------------------------------------------
// Situação do dia sugerida pela chuva (mesma regra da importação antiga)
function deriveDayFields(r) {
  const total = num(r.rainfall_mm);
  const m = num(r.morning_mm);
  const a = num(r.afternoon_mm);
  const n = num(r.night_mm);
  return {
    morning_weather: m >= 10 ? 'CHUVA_FORTE' : m > 0 ? 'CHUVA_FRACA' : 'SOL',
    afternoon_weather: a >= 25 ? 'IMPRATICAVEL' : a >= 10 ? 'CHUVA_FORTE' : a > 0 ? 'CHUVA_FRACA' : 'SOL',
    night_weather: n >= 10 ? 'CHUVA_FORTE' : n > 0 ? 'CHUVA_FRACA' : 'SEM_EXPEDIENTE',
    work_impact: total >= 30 ? 'PARALISACAO_TOTAL' : total >= 10 ? 'IMPACTO_PARCIAL' : 'SEM_IMPACTO',
    hours_lost: total >= 30 ? 8 : total >= 10 ? 3 : 0
  };
}

// Turnos: arquivo diário (sem abertura por turno) vai inteiro para a Tarde.
function normalizeShifts(r) {
  const total = round1(r.rainfall_mm);
  let m = round1(r.morning_mm);
  let a = round1(r.afternoon_mm);
  let n = round1(r.night_mm);
  if (m === 0 && a === 0 && n === 0 && total > 0) a = total;
  return { rainfall_mm: total, morning_mm: m, afternoon_mm: a, night_mm: n };
}

function createRainStationService(db, { getActiveClosure, syncRdoWeather, monthOf }) {
  const q = {
    station: db.prepare('SELECT * FROM rain_stations WHERE id = ?'),
    reading: db.prepare('SELECT * FROM rain_station_readings WHERE station_id = ? AND record_date = ?'),
    stationForDate: db.prepare(`
      SELECT s.*, l.valid_from, l.id AS link_id FROM project_rain_stations l
      JOIN rain_stations s ON s.id = l.station_id
      WHERE l.project_id = ? AND l.valid_from <= ?
      ORDER BY l.valid_from DESC LIMIT 1
    `),
    links: db.prepare(`
      SELECT l.*, s.name AS station_name, s.code AS station_code, s.kind AS station_kind
      FROM project_rain_stations l JOIN rain_stations s ON s.id = l.station_id
      WHERE l.project_id = ? ORDER BY l.valid_from ASC
    `),
    linksOfStation: db.prepare(`
      SELECT l.*, p.code AS project_code, p.name AS project_name FROM project_rain_stations l
      JOIN projects p ON p.id = l.project_id WHERE l.station_id = ? ORDER BY p.code, l.valid_from
    `),
    dayRow: db.prepare('SELECT * FROM pluviometry WHERE project_id = ? AND record_date = ? ORDER BY id DESC LIMIT 1')
  };

  const isLocked = (pid, date) => Boolean(getActiveClosure(pid, monthOf(date)));
  const projectRow = db.prepare('SELECT id, parent_id, COALESCE(is_group, 0) AS is_group FROM projects WHERE id = ?');
  const isGroup = (pid) => Boolean(projectRow.get(Number(pid))?.is_group);
  // Sub-obra sem vínculo próprio usa a base da obra principal
  const linkSourcePid = (pid) => {
    pid = Number(pid);
    if (q.links.all(pid).length) return pid;
    const p = projectRow.get(pid);
    const parent = p?.parent_id ? projectRow.get(Number(p.parent_id)) : null;
    return parent && parent.is_group ? Number(parent.id) : pid;
  };
  const stationForDate = (pid, date) => q.stationForDate.get(linkSourcePid(pid), date) || null;

  // Período [início, fim) em que a obra usa cada vínculo (from_parent = vem da obra principal)
  const linkRanges = (pid) => {
    const source = linkSourcePid(pid);
    const links = q.links.all(source);
    return links.map((l, i) => ({
      ...l,
      valid_to: links[i + 1] ? links[i + 1].valid_from : null,
      from_parent: source !== Number(pid)
    }));
  };

  // Sub-obras que acompanham a base da principal (não têm vínculo próprio)
  const inheritingChildren = (groupId) =>
    db
      .prepare('SELECT id FROM projects WHERE parent_id = ?')
      .all(Number(groupId))
      .map((r) => Number(r.id))
      .filter((cid) => q.links.all(cid).length === 0);

  // Obras que, naquela data, usam a base (a principal não guarda chuva: passa às sub-obras)
  const projectsUsingOn = (stationId, date) => {
    const linked = [...new Set(q.linksOfStation.all(Number(stationId)).map((l) => Number(l.project_id)))];
    const pids = [...new Set(linked.flatMap((pid) => (isGroup(pid) ? inheritingChildren(pid) : [pid])))];
    return pids.filter((pid) => stationForDate(pid, date)?.id === Number(stationId));
  };

  // Leva a leitura da base para o registro da obra. Retorna o que aconteceu.
  const applyReadingToProject = (pid, reading, station, userId) => {
    const date = reading.record_date;
    if (isLocked(pid, date)) return 'locked';
    const row = q.dayRow.get(pid, date);
    const shifts = normalizeShifts(reading);
    const tMin = optNum(reading.temperature_min);
    const tMax = optNum(reading.temperature_max);
    if (row && Number(row.local_override)) return 'override';
    if (row) {
      const equal =
        Number(row.station_id) === Number(station.id) &&
        sameNum(row.rainfall_mm, shifts.rainfall_mm) && sameNum(row.morning_mm, shifts.morning_mm) &&
        sameNum(row.afternoon_mm, shifts.afternoon_mm) && sameNum(row.night_mm, shifts.night_mm) &&
        sameNum(row.temperature_min, tMin) && sameNum(row.temperature_max, tMax);
      if (equal) return 'same';
      const derived = Number(row.manual_fields) ? {} : deriveDayFields(shifts);
      db.prepare(`
        UPDATE pluviometry SET rainfall_mm = ?, morning_mm = ?, afternoon_mm = ?, night_mm = ?,
          temperature_min = ?, temperature_max = ?, station_id = ?, station_name = ?,
          morning_weather = COALESCE(?, morning_weather), afternoon_weather = COALESCE(?, afternoon_weather),
          night_weather = COALESCE(?, night_weather), work_impact = COALESCE(?, work_impact), hours_lost = COALESCE(?, hours_lost)
        WHERE id = ?
      `).run(
        shifts.rainfall_mm, shifts.morning_mm, shifts.afternoon_mm, shifts.night_mm,
        tMin, tMax, station.id, station.name,
        derived.morning_weather ?? null, derived.afternoon_weather ?? null, derived.night_weather ?? null,
        derived.work_impact ?? null, derived.hours_lost ?? null,
        row.id
      );
      syncRdoWeather(pid, date);
      return 'updated';
    }
    const d = deriveDayFields(shifts);
    db.prepare(`
      INSERT INTO pluviometry (
        project_id, user_id, record_date, morning_weather, afternoon_weather, night_weather,
        rainfall_mm, morning_mm, afternoon_mm, night_mm, work_impact, hours_lost, production_tons,
        station_name, temperature_min, temperature_max, notes, station_id, local_override, manual_fields
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, '', ?, 0, 0)
    `).run(
      pid, userId || null, date, d.morning_weather, d.afternoon_weather, d.night_weather,
      shifts.rainfall_mm, shifts.morning_mm, shifts.afternoon_mm, shifts.night_mm, d.work_impact, d.hours_lost,
      station.name, tMin, tMax, station.id
    );
    syncRdoWeather(pid, date);
    return 'created';
  };

  const fanOut = (station, reading, userId, skipPid) => {
    const out = [];
    for (const pid of projectsUsingOn(station.id, reading.record_date)) {
      if (pid === skipPid) continue;
      out.push({ pid, result: applyReadingToProject(pid, reading, station, userId) });
    }
    return out;
  };

  // Refaz a obra inteira a partir dos vínculos (depois de vincular, trocar ou remover base)
  const resyncProject = (pid, userId) => {
    pid = Number(pid);
    const counts = { created: 0, updated: 0, removed: 0, locked: 0 };
    if (isGroup(pid)) {
      // Vínculo da principal vale para as sub-obras sem base própria
      for (const cid of inheritingChildren(pid)) {
        const c = resyncProject(cid, userId);
        for (const k of Object.keys(counts)) counts[k] += c[k];
      }
      return counts;
    }
    // 1) Registros que vieram de uma base que não vale mais naquela data
    const fromBases = db.prepare('SELECT * FROM pluviometry WHERE project_id = ? AND station_id IS NOT NULL AND COALESCE(local_override, 0) = 0').all(pid);
    for (const row of fromBases) {
      const st = stationForDate(pid, row.record_date);
      if (st && st.id === Number(row.station_id)) continue;
      if (isLocked(pid, row.record_date)) { counts.locked++; continue; }
      const reading = st ? q.reading.get(st.id, row.record_date) : null;
      if (reading) continue; // passo 2 atualiza
      if (Number(row.manual_fields)) {
        // A obra preencheu a situação do dia: mantém o registro como lançamento local
        db.prepare('UPDATE pluviometry SET station_id = NULL, local_override = 1 WHERE id = ?').run(row.id);
      } else {
        db.prepare('DELETE FROM pluviometry WHERE id = ?').run(row.id);
        counts.removed++;
      }
    }
    // 2) Leituras de cada base no período em que a obra usa
    for (const l of linkRanges(pid)) {
      const station = q.station.get(l.station_id);
      const readings = db
        .prepare(`SELECT * FROM rain_station_readings WHERE station_id = ? AND record_date >= ? ${l.valid_to ? 'AND record_date < ?' : ''} ORDER BY record_date`)
        .all(...[l.station_id, l.valid_from, ...(l.valid_to ? [l.valid_to] : [])]);
      for (const r of readings) {
        const res = applyReadingToProject(pid, r, station, userId);
        if (res === 'created') counts.created++;
        else if (res === 'updated') counts.updated++;
        else if (res === 'locked') counts.locked++;
      }
    }
    return counts;
  };

  const ensureOwnStation = (pid) => {
    const p = db.prepare('SELECT id, code, name FROM projects WHERE id = ?').get(pid);
    const info = db
      .prepare("INSERT INTO rain_stations (name, kind, owner_project_id) VALUES (?, 'OBRA', ?)")
      .run(`Pluviômetro da obra ${p?.code || p?.name || pid}`, pid);
    const sid = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO project_rain_stations (project_id, station_id, valid_from) VALUES (?, ?, ?)').run(pid, sid, SINCE_START);
    return q.station.get(sid);
  };

  const upsertReading = (stationId, r, source, userId) => {
    const s = normalizeShifts(r);
    db.prepare(`
      INSERT INTO rain_station_readings (station_id, record_date, rainfall_mm, morning_mm, afternoon_mm, night_mm, temperature_min, temperature_max, source, user_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT (station_id, record_date) DO UPDATE SET
        rainfall_mm = excluded.rainfall_mm, morning_mm = excluded.morning_mm, afternoon_mm = excluded.afternoon_mm,
        night_mm = excluded.night_mm, temperature_min = excluded.temperature_min, temperature_max = excluded.temperature_max,
        source = excluded.source, user_id = excluded.user_id, updated_at = CURRENT_TIMESTAMP
    `).run(stationId, r.record_date, s.rainfall_mm, s.morning_mm, s.afternoon_mm, s.night_mm, optNum(r.temperature_min), optNum(r.temperature_max), source || null, userId || null);
    return q.reading.get(stationId, r.record_date);
  };

  // Depois que a obra salva um dia pelo formulário (novo ou edição)
  const afterManualSave = (rowId, userId) => {
    const row = db.prepare('SELECT * FROM pluviometry WHERE id = ?').get(rowId);
    if (!row) return;
    const pid = Number(row.project_id);
    let st = stationForDate(pid, row.record_date);
    if (!st && !q.links.all(pid).length) st = ensureOwnStation(pid);
    if (!st) {
      db.prepare('UPDATE pluviometry SET station_id = NULL, local_override = 1, manual_fields = 1 WHERE id = ?').run(rowId);
      return;
    }
    if (st.kind === 'OBRA') {
      // Pluviômetro de canteiro: o valor digitado é a leitura da base e vale para as outras obras dela
      const reading = upsertReading(st.id, row, 'Lançamento na obra', userId);
      db.prepare('UPDATE pluviometry SET station_id = ?, station_name = ?, local_override = 0, manual_fields = 1 WHERE id = ?').run(st.id, st.name, rowId);
      fanOut(st, reading, userId, pid);
      return;
    }
    const reading = q.reading.get(st.id, row.record_date);
    const s = normalizeShifts(row);
    const equal =
      reading && sameNum(reading.rainfall_mm, s.rainfall_mm) && sameNum(reading.morning_mm, s.morning_mm) &&
      sameNum(reading.afternoon_mm, s.afternoon_mm) && sameNum(reading.night_mm, s.night_mm);
    db.prepare('UPDATE pluviometry SET station_id = ?, local_override = ?, manual_fields = 1 WHERE id = ?').run(st.id, equal ? 0 : 1, rowId);
  };

  // Antes de excluir um dia da obra: se ele é leitura de um pluviômetro de canteiro, apaga na base também
  const beforeDelete = (row) => {
    if (!row.station_id || Number(row.local_override)) return;
    const st = q.station.get(row.station_id);
    if (!st || st.kind !== 'OBRA') return;
    db.prepare('DELETE FROM rain_station_readings WHERE station_id = ? AND record_date = ?').run(st.id, row.record_date);
    const others = db
      .prepare('SELECT * FROM pluviometry WHERE station_id = ? AND record_date = ? AND id <> ? AND COALESCE(local_override, 0) = 0 AND COALESCE(manual_fields, 0) = 0')
      .all(st.id, row.record_date, row.id);
    for (const o of others) {
      if (!isLocked(o.project_id, o.record_date)) db.prepare('DELETE FROM pluviometry WHERE id = ?').run(o.id);
    }
  };

  // Compara o arquivo com o que a base já tem, dia a dia
  const previewImport = (stationId, records) => {
    const station = q.station.get(Number(stationId));
    const days = [];
    const counts = { new: 0, diff: 0, same: 0, no_data: 0 };
    for (const r of records) {
      if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.record_date || ''))) continue;
      if (r.no_data) {
        counts.no_data++;
        days.push({ record_date: r.record_date, status: 'no_data', file_mm: null, base_mm: null });
        continue;
      }
      const existing = q.reading.get(station.id, r.record_date);
      const fileMm = round1(r.rainfall_mm);
      let status = 'new';
      if (existing) status = sameNum(existing.rainfall_mm, fileMm) ? 'same' : 'diff';
      counts[status]++;
      days.push({ record_date: r.record_date, status, file_mm: fileMm, base_mm: existing ? round1(existing.rainfall_mm) : null });
    }
    days.sort((a, b) => a.record_date.localeCompare(b.record_date));
    const links = q.linksOfStation.all(station.id);
    const projects = [...new Map(links.map((l) => [l.project_id, { id: l.project_id, code: l.project_code, name: l.project_name }])).values()];
    // Meses fechados no RDO de alguma obra que usa a base
    const months = [...new Set(days.map((d) => monthOf(d.record_date)))];
    const locked = [];
    for (const p of projects) {
      for (const m of months) if (getActiveClosure(p.id, m)) locked.push({ project_id: p.id, project_code: p.code, month: m });
    }
    return { station, days, counts, projects, locked_months: locked };
  };

  // Grava o arquivo na base e leva para as obras vinculadas.
  // mode KEEP: só dias novos; UPDATE: também troca os dias diferentes.
  const runImport = (stationId, records, mode, source, userId) => {
    const station = q.station.get(Number(stationId));
    const result = { created: 0, updated: 0, kept: 0, same: 0, no_data: 0, projects: {}, locked_days: 0, override_days: 0 };
    db.exec('BEGIN');
    try {
      for (const r of records) {
        if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.record_date || ''))) continue;
        if (r.no_data) { result.no_data++; continue; }
        const existing = q.reading.get(station.id, r.record_date);
        let reading;
        if (!existing) {
          reading = upsertReading(station.id, r, source, userId);
          result.created++;
        } else if (sameNum(existing.rainfall_mm, r.rainfall_mm)) {
          reading = existing;
          result.same++;
        } else if (mode === 'UPDATE') {
          reading = upsertReading(station.id, r, source, userId);
          result.updated++;
        } else {
          reading = existing;
          result.kept++;
        }
        for (const { pid, result: res } of fanOut(station, reading, userId)) {
          if (res === 'locked') result.locked_days++;
          else if (res === 'override') result.override_days++;
          else if (res === 'created' || res === 'updated') result.projects[pid] = (result.projects[pid] || 0) + 1;
        }
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    return result;
  };

  return {
    SINCE_START,
    stationForDate,
    // Só a base vigente na data, inclusive quando herdada da obra principal.
    readingForProject(pid, date) {
      const station = stationForDate(pid, date);
      const reading = station && q.reading.get(station.id, date);
      if (!reading) return null;
      const shifts = normalizeShifts(reading);
      return {
        project_id: Number(pid), record_date: date, station_id: station.id,
        station_name: station.name, from_station: true,
        ...shifts, ...deriveDayFields(shifts), hours_lost: null
      };
    },
    linkRanges,
    resyncProject,
    afterManualSave,
    beforeDelete,
    previewImport,
    runImport,
    linksOfStation: (sid) => q.linksOfStation.all(Number(sid)),
    getStation: (sid) => q.station.get(Number(sid))
  };
}

// ----------------------------------------------------------------------------
// Rotas
// ----------------------------------------------------------------------------
const KINDS = ['INMET', 'OBRA'];
const MAX_IMPORT_DAYS = 1500;

function registerRainStationRoutes(app, { db, authenticate, canUserAccessProject, service }) {
  const stationView = (s, user) => {
    const links = service.linksOfStation(s.id);
    const stats = db
      .prepare('SELECT COUNT(*) AS days, MIN(record_date) AS first_date, MAX(record_date) AS last_date FROM rain_station_readings WHERE station_id = ?')
      .get(s.id);
    return {
      ...s,
      days: stats.days,
      first_date: stats.first_date,
      last_date: stats.last_date,
      links: links.filter((l) => canUserAccessProject(user, l.project_id)),
      links_total: links.length
    };
  };

  const cleanText = (v, max = 120) => String(v || '').trim().slice(0, max);

  app.get('/api/rain-stations', authenticate, (req, res) => {
    const list = db.prepare('SELECT * FROM rain_stations ORDER BY kind, name').all();
    res.json(list.map((s) => stationView(s, req.user)));
  });

  app.post('/api/rain-stations', authenticate, (req, res) => {
    const name = cleanText(req.body?.name);
    const kind = KINDS.includes(req.body?.kind) ? req.body.kind : 'INMET';
    if (!name) return res.status(400).json({ error: 'Informe o nome da base.' });
    const code = cleanText(req.body?.code, 12).toUpperCase() || (kind === 'INMET' ? stationCodeFrom(name) : null);
    if (code && db.prepare('SELECT 1 FROM rain_stations WHERE code = ?').get(code)) {
      return res.status(409).json({ error: `Já existe uma base com o código ${code}.` });
    }
    const info = db
      .prepare('INSERT INTO rain_stations (name, code, kind, city) VALUES (?, ?, ?, ?)')
      .run(name, code || null, kind, cleanText(req.body?.city) || null);
    res.status(201).json(stationView(service.getStation(Number(info.lastInsertRowid)), req.user));
  });

  app.put('/api/rain-stations/:id', authenticate, (req, res) => {
    const s = service.getStation(req.params.id);
    if (!s) return res.status(404).json({ error: 'Base não encontrada.' });
    const name = cleanText(req.body?.name) || s.name;
    const code = req.body?.code !== undefined ? cleanText(req.body.code, 12).toUpperCase() || null : s.code;
    if (code && db.prepare('SELECT 1 FROM rain_stations WHERE code = ? AND id <> ?').get(code, s.id)) {
      return res.status(409).json({ error: `Já existe uma base com o código ${code}.` });
    }
    const city = req.body?.city !== undefined ? cleanText(req.body.city) || null : s.city;
    db.prepare('UPDATE rain_stations SET name = ?, code = ?, city = ? WHERE id = ?').run(name, code, city, s.id);
    db.prepare('UPDATE pluviometry SET station_name = ? WHERE station_id = ? AND COALESCE(local_override, 0) = 0').run(name, s.id);
    res.json(stationView(service.getStation(s.id), req.user));
  });

  app.delete('/api/rain-stations/:id', authenticate, (req, res) => {
    const s = service.getStation(req.params.id);
    if (!s) return res.status(404).json({ error: 'Base não encontrada.' });
    if (service.linksOfStation(s.id).length) {
      return res.status(409).json({ error: 'Esta base ainda é usada por obras. Troque a base dessas obras antes de excluir.' });
    }
    db.prepare('UPDATE pluviometry SET station_id = NULL, local_override = 1 WHERE station_id = ?').run(s.id);
    db.prepare('DELETE FROM rain_station_readings WHERE station_id = ?').run(s.id);
    db.prepare('DELETE FROM rain_stations WHERE id = ?').run(s.id);
    res.json({ success: true });
  });

  // Vínculos da obra (qual base vale a partir de qual data)
  app.get('/api/rain-stations/project/:pid', authenticate, (req, res) => {
    const pid = Number(req.params.pid);
    if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
    res.json(service.linkRanges(pid));
  });

  app.post('/api/rain-stations/project/:pid', authenticate, (req, res) => {
    const pid = Number(req.params.pid);
    if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
    const station = service.getStation(req.body?.station_id);
    if (!station) return res.status(400).json({ error: 'Escolha a base pluviométrica.' });
    const raw = String(req.body?.valid_from || '').trim();
    if (raw && !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return res.status(400).json({ error: 'Data de início inválida.' });
    const validFrom = raw || service.SINCE_START;
    db.exec('BEGIN');
    try {
      db.prepare(`
        INSERT INTO project_rain_stations (project_id, station_id, valid_from) VALUES (?, ?, ?)
        ON CONFLICT (project_id, valid_from) DO UPDATE SET station_id = excluded.station_id
      `).run(pid, station.id, validFrom);
      const counts = service.resyncProject(pid, req.user.id);
      db.exec('COMMIT');
      res.status(201).json({ links: service.linkRanges(pid), ...counts });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });

  app.delete('/api/rain-stations/project/:pid/:linkId', authenticate, (req, res) => {
    const pid = Number(req.params.pid);
    if (!canUserAccessProject(req.user, pid)) return res.status(403).json({ error: 'Sem acesso a esta obra.' });
    const l = db.prepare('SELECT * FROM project_rain_stations WHERE id = ? AND project_id = ?').get(Number(req.params.linkId), pid);
    if (!l) return res.status(404).json({ error: 'Vínculo não encontrado.' });
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM project_rain_stations WHERE id = ?').run(l.id);
      const counts = service.resyncProject(pid, req.user.id);
      db.exec('COMMIT');
      res.json({ links: service.linkRanges(pid), ...counts });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });

  const readRecords = (req, res) => {
    const records = Array.isArray(req.body?.records) ? req.body.records : null;
    if (!records || !records.length) {
      res.status(400).json({ error: 'O arquivo não tem dias para importar.' });
      return null;
    }
    if (records.length > MAX_IMPORT_DAYS) {
      res.status(400).json({ error: `O arquivo tem ${records.length} dias. Importe no máximo ${MAX_IMPORT_DAYS} dias por vez.` });
      return null;
    }
    return records;
  };

  app.post('/api/rain-stations/:id/import/preview', authenticate, (req, res) => {
    const s = service.getStation(req.params.id);
    if (!s) return res.status(404).json({ error: 'Base não encontrada.' });
    const records = readRecords(req, res);
    if (!records) return;
    res.json(service.previewImport(s.id, records));
  });

  app.post('/api/rain-stations/:id/import', authenticate, (req, res) => {
    const s = service.getStation(req.params.id);
    if (!s) return res.status(404).json({ error: 'Base não encontrada.' });
    const records = readRecords(req, res);
    if (!records) return;
    const mode = req.body?.mode === 'UPDATE' ? 'UPDATE' : 'KEEP';
    const source = cleanText(req.body?.source_file, 160) || 'CSV INMET';
    const result = service.runImport(s.id, records, mode, source, req.user.id);
    const names = db.prepare('SELECT id, code, name FROM projects').all();
    result.project_list = Object.entries(result.projects).map(([pid, days]) => {
      const p = names.find((n) => n.id === Number(pid));
      return { id: Number(pid), code: p?.code, name: p?.name, days };
    });
    res.status(201).json(result);
  });
}

module.exports = {
  ensureRainStationTables,
  migratePluviometryToStations,
  createRainStationService,
  registerRainStationRoutes,
  deriveDayFields,
  normalizeShifts
};
