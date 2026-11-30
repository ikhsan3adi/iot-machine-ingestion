import Fastify from 'fastify';
import { query } from './db.js';
import { getLatest, getReadings, getStatusCodes, getRulesForMachine, getConnectionState } from './repository.js';
import { replaceRulesBlock, ingest } from './service.js';

export function buildApp(options = {}) {
  const app = Fastify({ logger: false });

  const deps = {
    query: options.query ?? query,
    getLatest: options.getLatest ?? getLatest,
    getReadings: options.getReadings ?? getReadings,
    getStatusCodes: options.getStatusCodes ?? getStatusCodes,
    getRulesForMachine: options.getRulesForMachine ?? getRulesForMachine,
    getConnectionState: options.getConnectionState ?? getConnectionState,
    replaceRulesBlock: options.replaceRulesBlock ?? replaceRulesBlock,
    ingest: options.ingest ?? ingest,
  };

  app.get('/api/health', async (request, reply) => {
    try {
      await deps.query('SELECT 1');
      return { status: 'ok', db: true };
    } catch (err) {
      reply.code(503);
      return { status: 'degraded', db: false, error: err.message };
    }
  });

  app.get('/api/status-codes', async () => {
    const rows = await deps.getStatusCodes();
    return rows;
  });

  app.get('/api/latest', async (request, reply) => {
    const { machine_id: machineId } = request.query;
    if (!machineId) return reply.code(400).send({ error: 'machine_id wajib ada' });
    const row = await deps.getLatest(machineId);
    if (!row) return reply.code(404).send({ error: 'Belum ada data untuk mesin ini' });
    return row;
  });

  app.get('/api/readings', async (request, reply) => {
    const { machine_id: machineId, from, to, limit } = request.query;
    if (!machineId) return reply.code(400).send({ error: 'machine_id wajib ada' });
    const rows = await deps.getReadings({ machineId, from, to, limit });
    return rows;
  });

  app.get('/api/machines/:machineId/connection', async (request, reply) => {
    const { machineId } = request.params;
    const row = await deps.getConnectionState(machineId);
    if (!row) return reply.code(404).send({ error: `Belum ada status koneksi untuk mesin ${machineId}` });
    return row;
  });

  app.get('/api/machines/:machineId/status-rules', async (request, reply) => {
    const { machineId } = request.params;
    const rows = await deps.getRulesForMachine(machineId, { currentOnly: true });
    return rows;
  });

  app.put('/api/machines/:machineId/status-rules', async (request, reply) => {
    const { machineId } = request.params;
    const { rules } = request.body ?? {};
    if (!Array.isArray(rules) || rules.length === 0) {
      return reply.code(400).send({ error: 'Body harus berisi array rules yang tidak kosong' });
    }
    try {
      const inserted = await deps.replaceRulesBlock(machineId, rules);
      return { machine_id: machineId, rules: inserted };
    } catch (err) {
      const message = err.message ?? 'Gagal mengganti aturan';
      const clientError =
        message.includes('tidak dikenal') ||
        message.includes('tidak valid') ||
        ['23P01', '23514', '23505'].includes(err.code);
      reply.code(clientError ? 400 : 500);
      return { error: message };
    }
  });

  return app;
}
