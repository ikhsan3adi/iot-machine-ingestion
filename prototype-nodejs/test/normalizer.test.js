import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeModbus, normalizeMqtt } from '../src/normalizer.js';

test('normalizeModbus: bagi nilai dengan scale', () => {
  const out = normalizeModbus({
    machineId: 'M001',
    source: 'modbus_tcp',
    register: 0,
    value: 250,
    scale: 100,
    readAt: '2026-11-30T08:00:00.000Z',
  });
  assert.equal(out.rawValue, 2.5);
  assert.equal(out.source, 'modbus_tcp');
  assert.equal(out.machineId, 'M001');
  assert.equal(out.timestamp, '2026-11-30T08:00:00.000Z');
});

test('normalizeModbus: tanpa readAt memakai timestamp sekarang', () => {
  const before = new Date().toISOString();
  const out = normalizeModbus({ machineId: 'M001', source: 'modbus_rtu', register: 0, value: 150, scale: 100 });
  assert.equal(out.rawValue, 1.5);
  assert.ok(out.timestamp >= before);
});

test('normalizeMqtt: pakai machineId dari body', () => {
  const out = normalizeMqtt('factory/kinco/M001/telemetry', JSON.stringify({
    machineId: 'M001',
    timestamp: '2026-11-30T08:00:00.000Z',
    rawValue: 3.5,
  }));
  assert.equal(out.rawValue, 3.5);
  assert.equal(out.source, 'mqtt');
  assert.equal(out.quality, 'GOOD');
});

test('normalizeMqtt: body bukan JSON -> error', () => {
  assert.throws(() => normalizeMqtt('factory/kinco/M001/telemetry', 'bukan json'), /JSON/);
});

test('normalizeMqtt: rawValue null -> quality BAD', () => {
  const out = normalizeMqtt('factory/kinco/M001/telemetry', JSON.stringify({
    machineId: 'M001',
    timestamp: '2026-11-30T08:00:00.000Z',
    rawValue: null,
  }));
  assert.equal(out.rawValue, null);
  assert.equal(out.quality, 'BAD');
});

test('normalizeMqtt: field tak dikenal ditolak (strict)', () => {
  assert.throws(() => normalizeMqtt('factory/kinco/M001/telemetry', JSON.stringify({
    machineId: 'M001',
    timestamp: '2026-11-30T08:00:00.000Z',
    rawValue: 1.5,
    extra: 'x',
  })));
});