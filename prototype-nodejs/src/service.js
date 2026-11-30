import { config } from './config.js';
import { query } from './db.js';
import { getRulesForMachine, replaceRules, machineExists, getRuleStatusCodes, insertReading, setConnectionState } from './repository.js';
import { classifyCandidate } from './classifier.js';
import { validateCandidate, validateRuleShape } from './validator.js';
import { logger } from './logger.js';

let cache = { ttl: 0, rules: new Map() };

function readCache() {
  if (Date.now() < cache.ttl) return cache.rules;
  return null;
}

async function loadRules(machineId) {
  const valid = readCache();
  if (valid && valid.has(machineId)) return valid.get(machineId);
  const rows = await getRulesForMachine(machineId, { currentOnly: true });
  const rules = rows.map((row) => ({
    id: row.id,
    minValue: Number(row.min_value),
    maxValue: Number(row.max_value),
    statusCode: row.status_code,
    priority: row.priority,
  }));
  if (!cache.rules) cache.rules = new Map();
  cache.rules.set(machineId, rules);
  cache.ttl = Date.now() + config.ruleCacheTtlMs;
  return rules;
}

export function clearRuleCache() {
  cache = { ttl: 0, rules: new Map() };
}

export async function ingest(candidate) {
  const validation = validateCandidate(candidate);
  if (!validation.valid) {
    return { accepted: false, reason: `Data tidak valid: ${validation.errors.join(', ')}` };
  }

  const data = validation.data;
  const exists = await machineExists(data.machineId);
  if (!exists) return { accepted: false, reason: `Mesin ${data.machineId} tidak dikenal` };

  const rules = await loadRules(data.machineId);
  let classification;
  try {
    classification = classifyCandidate(data, rules);
  } catch (err) {
    return { accepted: false, reason: `Klasifikasi gagal: ${err.message}` };
  }

  const inserted = await insertReading({
    time: new Date(data.timestamp).toISOString(),
    receivedAt: new Date().toISOString(),
    machineId: data.machineId,
    rawValue: data.rawValue,
    source: data.source,
    quality: data.quality,
    statusCode: classification.statusCode,
    ruleId: classification.ruleId,
    validationNote: classification.validationNote,
  });

  await setConnectionState(data.machineId, 'ONLINE', { lastSeen: new Date().toISOString() });

  return {
    accepted: inserted,
    machineId: data.machineId,
    statusCode: classification.statusCode,
    ruleId: classification.ruleId,
    reason: !inserted ? 'Baris sudah ada (timestamp duplikat)' : undefined,
  };
}

export async function watchdog(machineId) {
  const res = await query(
    `SELECT last_seen FROM machine_connection_state WHERE machine_id = $1`,
    [machineId]
  );
  const row = res.rows[0];
  if (!row) return;
  if (!row.last_seen) return;
  const stale = Date.now() - new Date(row.last_seen).getTime();
  if (stale > config.watchdogTimeoutMs) {
    await setConnectionState(machineId, 'OFFLINE', { lastError: `Tidak ada data selama ${Math.round(stale / 1000)} detik` });
  }
}

export async function replaceRulesBlock(machineId, rules) {
  const validated = [];
  for (const rule of rules) {
    const res = validateRuleShape(rule);
    if (!res.valid) throw new Error(`Rule tidak valid: ${res.errors.join('; ')}`);
    validated.push({ ...rule, ...res.overrides });
  }
  if (!(await machineExists(machineId))) throw new Error(`Mesin ${machineId} tidak dikenal`);
  const statuses = await getRuleStatusCodes(validated.map((r) => r.statusCode));
  for (const rule of validated) {
    if (!statuses.includes(rule.statusCode)) {
      throw new Error(`Status ${rule.statusCode} bukan status RULE yang dikenal`);
    }
  }
  const mapped = validated.map((rule) => ({
    minValue: rule.minValue,
    maxValue: rule.maxValue,
    statusCode: rule.statusCode,
    priority: rule.priority,
    note: rule.note,
  }));
  const rows = await replaceRules(machineId, mapped);
  clearRuleCache();
  return rows;
}
