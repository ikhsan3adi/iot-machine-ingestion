import { pool, query } from './db.js';

export async function insertReading({
  time,
  receivedAt,
  machineId,
  rawValue,
  source,
  quality,
  statusCode,
  ruleId,
  validationNote,
}) {
  const res = await query(
    `INSERT INTO machine_readings
       (time, received_at, machine_id, raw_value, source, quality, status_code, rule_id, validation_note)
     VALUES ($1, COALESCE($2, now()), $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (machine_id, time) DO NOTHING
     RETURNING time`,
    [time, receivedAt ?? null, machineId, rawValue, source, quality, statusCode, ruleId, validationNote ?? null]
  );
  return res.rowCount > 0;
}

export async function setConnectionState(machineId, state, { lastSeen = null, lastError = null } = {}) {
  await query(
    `INSERT INTO machine_connection_state (machine_id, connection_state, last_seen, last_error)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (machine_id) DO UPDATE SET
       connection_state = EXCLUDED.connection_state,
       last_seen = COALESCE(EXCLUDED.last_seen, machine_connection_state.last_seen),
       last_error = EXCLUDED.last_error,
       updated_at = now()`,
    [machineId, state, lastSeen, lastError]
  );
}

export async function getConnectionState(machineId) {
  const res = await query(
    `SELECT machine_id, connection_state, last_seen, last_error, updated_at
     FROM machine_connection_state
     WHERE machine_id = $1`,
    [machineId]
  );
  return res.rows[0] ?? null;
}

export async function getLatest(machineId) {
  const res = await query(
    `SELECT mr.time, mr.received_at, mr.machine_id, mr.raw_value, mr.source, mr.quality,
            mr.status_code, sc.label AS status_label, mr.rule_id, mr.validation_note
     FROM machine_readings mr
     JOIN status_codes sc ON sc.code = mr.status_code
     WHERE mr.machine_id = $1
     ORDER BY mr.time DESC
     LIMIT 1`,
    [machineId]
  );
  return res.rows[0] ?? null;
}

export async function getReadings({ machineId, from, to, limit = 100 }) {
  const conditions = ['mr.machine_id = $1'];
  const params = [machineId];
  let index = 2;

  if (from) {
    conditions.push(`mr.time >= $${index++}`);
    params.push(from);
  }
  if (to) {
    conditions.push(`mr.time <= $${index++}`);
    params.push(to);
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 1000);
  params.push(safeLimit);

  const res = await query(
    `SELECT mr.time, mr.received_at, mr.machine_id, mr.raw_value, mr.source, mr.quality,
            mr.status_code, sc.label AS status_label, mr.rule_id, mr.validation_note
     FROM machine_readings mr
     JOIN status_codes sc ON sc.code = mr.status_code
     WHERE ${conditions.join(' AND ')}
     ORDER BY mr.time DESC
     LIMIT $${index}`,
    params
  );
  return res.rows;
}

export async function getStatusCodes() {
  const res = await query(
    `SELECT code, label, severity, sort_order, kind
     FROM status_codes
     ORDER BY sort_order`
  );
  return res.rows;
}

export async function getRulesForMachine(machineId, { metric = 'raw_value', currentOnly = false } = {}) {
  const currentFilter = currentOnly ? 'AND (sr.effective_to IS NULL OR sr.effective_to > now())' : '';
  const res = await query(
    `SELECT sr.id, sr.machine_id, sr.metric, sr.min_value, sr.max_value, sr.status_code,
            sc.label AS status_label, sr.priority, sr.active, sr.effective_from, sr.effective_to, sr.note
     FROM status_rules sr
     JOIN status_codes sc ON sc.code = sr.status_code
     WHERE sr.machine_id = $1 AND sr.metric = $2 AND sr.active
       ${currentFilter}
     ORDER BY sr.effective_from DESC, sr.priority DESC, sr.min_value ASC`,
    [machineId, metric]
  );
  return res.rows;
}

export async function replaceRules(machineId, rules, { metric = 'raw_value' } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Satu set aturan menggantikan seluruh aturan aktif. Histori tetap tersimpan lewat effective_to.
    await client.query(
      `UPDATE status_rules
       SET effective_to = now()
       WHERE machine_id = $1 AND metric = $2 AND active
         AND (effective_to IS NULL OR effective_to > now())`,
      [machineId, metric]
    );

    const inserted = [];
    for (const rule of rules) {
      const res = await client.query(
        `INSERT INTO status_rules
           (machine_id, metric, min_value, max_value, status_code, priority, active, effective_from, note)
         VALUES ($1, $2, $3, $4, $5, $6, TRUE, now(), $7)
         RETURNING id, min_value, max_value, status_code, priority, effective_from, effective_to`,
        [machineId, metric, rule.minValue, rule.maxValue, rule.statusCode, rule.priority ?? 0, rule.note ?? null]
      );
      inserted.push(res.rows[0]);
    }

    await client.query('COMMIT');
    return inserted;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function machineExists(machineId) {
  const res = await query('SELECT 1 FROM machines WHERE machine_id = $1', [machineId]);
  return res.rowCount > 0;
}

export async function getRuleStatusCodes(codes) {
  const res = await query(
    `SELECT code FROM status_codes WHERE code = ANY($1) AND kind = $2`,
    [codes, 'RULE']
  );
  return res.rows.map((row) => row.code);
}
