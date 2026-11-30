import { z } from 'zod';

export const sourceSchema = z.enum(['modbus_tcp', 'modbus_rtu', 'mqtt']);

export const candidateSchema = z
  .object({
    machineId: z.string().min(1),
    timestamp: z.union([z.iso.datetime(), z.date()]),
    rawValue: z.union([z.number(), z.null()]),
    source: sourceSchema,
    quality: z.enum(['GOOD', 'BAD']).default('GOOD'),
    validationNote: z.string().nullish(),
  })
  .refine((data) => data.rawValue !== null || data.quality === 'BAD', {
    message: 'rawValue null harus disertai quality BAD',
    path: ['rawValue'],
  });

export function validateCandidate(value) {
  const result = candidateSchema.safeParse(value);
  if (result.success) return { valid: true, data: result.data };

  const messages = result.error.issues.map((issue) => issue.message);
  return { valid: false, errors: messages };
}

export function validateRuleShape(rule) {
  const problem = [];
  let overrides = {};
  if (rule.minValue == null || rule.maxValue == null) problem.push('minValue dan maxValue wajib ada');
  if (typeof rule.minValue !== 'number' || typeof rule.maxValue !== 'number') {
    problem.push('minValue dan maxValue harus angka');
  } else {
    if (rule.minValue > rule.maxValue) problem.push('minValue harus <= maxValue');
    overrides.minValue = Number(rule.minValue);
    overrides.maxValue = Number(rule.maxValue);
  }
  if (!rule.statusCode || typeof rule.statusCode !== 'string') problem.push('statusCode wajib ada');
  if (rule.priority != null && typeof rule.priority !== 'number') problem.push('priority harus angka');
  return { valid: problem.length === 0, errors: problem, overrides };
}
