import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyCandidate } from '../src/classifier.js';

const rules = [
  { id: 1, minValue: 0, maxValue: 0, statusCode: 'BREAKDOWN_MCB_OFF', priority: 100 },
  { id: 2, minValue: 1.1, maxValue: 2.0, statusCode: 'STANDBY_OFF', priority: 80 },
  { id: 3, minValue: 2.1, maxValue: 3.0, statusCode: 'STANDBY_ON', priority: 60 },
  { id: 4, minValue: 3.1, maxValue: 4.0, statusCode: 'RUN_WARMING_UP', priority: 40 },
  { id: 5, minValue: 4.1, maxValue: 6.0, statusCode: 'RUN_LOADING_WORK', priority: 20 },
];

test('classify: rawValue null -> INVALID', () => {
  const out = classifyCandidate({ rawValue: null }, rules);
  assert.equal(out.statusCode, 'INVALID');
  assert.equal(out.ruleId, null);
});

test('classify: 0 -> BREAKDOWN_MCB_OFF', () => {
  const out = classifyCandidate({ rawValue: 0 }, rules);
  assert.equal(out.statusCode, 'BREAKDOWN_MCB_OFF');
  assert.equal(out.ruleId, 1);
});

test('classify: 4.5 -> RUN_LOADING_WORK', () => {
  const out = classifyCandidate({ rawValue: 4.5 }, rules);
  assert.equal(out.statusCode, 'RUN_LOADING_WORK');
});

test('classify: batas bawah dan atas inklusif', () => {
  assert.equal(classifyCandidate({ rawValue: 1.1 }, rules).statusCode, 'STANDBY_OFF');
  assert.equal(classifyCandidate({ rawValue: 2.0 }, rules).statusCode, 'STANDBY_OFF');
  assert.equal(classifyCandidate({ rawValue: 2.1 }, rules).statusCode, 'STANDBY_ON');
  assert.equal(classifyCandidate({ rawValue: 3.0 }, rules).statusCode, 'STANDBY_ON');
  assert.equal(classifyCandidate({ rawValue: 3.1 }, rules).statusCode, 'RUN_WARMING_UP');
  assert.equal(classifyCandidate({ rawValue: 4.0 }, rules).statusCode, 'RUN_WARMING_UP');
  assert.equal(classifyCandidate({ rawValue: 4.1 }, rules).statusCode, 'RUN_LOADING_WORK');
  assert.equal(classifyCandidate({ rawValue: 6.0 }, rules).statusCode, 'RUN_LOADING_WORK');
});

test('classify: nilai di celah dan di luar rentang -> UNKNOWN', () => {
  for (const value of [1.0, 6.1, -1, 6.5, 1.05, 2.05]) {
    const out = classifyCandidate({ rawValue: value }, rules);
    assert.equal(out.statusCode, 'UNKNOWN', `nilai ${value} harus UNKNOWN`);
    assert.equal(out.ruleId, null);
  }
});

test('classify: tanpa rules -> UNKNOWN', () => {
  const out = classifyCandidate({ rawValue: 2.5 }, []);
  assert.equal(out.statusCode, 'UNKNOWN');
});