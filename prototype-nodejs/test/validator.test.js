import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCandidate, validateRuleShape } from '../src/validator.js';

test('validateCandidate: terima kandidat valid', () => {
  const res = validateCandidate({
    machineId: 'M001',
    timestamp: '2026-11-30T08:00:00.000Z',
    rawValue: 2.5,
    source: 'modbus_tcp',
  });
  assert.equal(res.valid, true);
  assert.equal(res.data.quality, 'GOOD');
});

test('validateCandidate: tolak timestamp tidak valid', () => {
  const res = validateCandidate({
    machineId: 'M001',
    timestamp: 'bukan-timestamp',
    rawValue: 2.5,
    source: 'mqtt',
  });
  assert.equal(res.valid, false);
  assert.ok(res.errors.length > 0);
});

test('validateCandidate: tolak source tidak dikenal', () => {
  const res = validateCandidate({
    machineId: 'M001',
    timestamp: new Date(),
    rawValue: 2.5,
    source: 'wifi',
  });
  assert.equal(res.valid, false);
});

test('validateCandidate: tolak rawValue string', () => {
  const res = validateCandidate({
    machineId: 'M001',
    timestamp: new Date(),
    rawValue: '2.5',
    source: 'modbus_rtu',
  });
  assert.equal(res.valid, false);
});

test('validateRuleShape: rule valid', () => {
  const res = validateRuleShape({
    minValue: 1.1,
    maxValue: 2.0,
    statusCode: 'STANDBY_OFF',
    priority: 80,
  });
  assert.equal(res.valid, true);
  assert.equal(res.overrides.minValue, 1.1);
});

test('validateRuleShape: tolak minValue > maxValue', () => {
  const res = validateRuleShape({ minValue: 5, maxValue: 1, statusCode: 'STANDBY_ON' });
  assert.equal(res.valid, false);
  assert.ok(res.errors.some((e) => e.includes('minValue harus <= maxValue')));
});

test('validateRuleShape: tolak statusCode hilang', () => {
  const res = validateRuleShape({ minValue: 0, maxValue: 1 });
  assert.equal(res.valid, false);
});