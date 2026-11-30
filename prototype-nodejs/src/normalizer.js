import { z } from 'zod';
import { sourceSchema, candidateSchema } from './validator.js';

const modbusPayload = z.object({
  machineId: z.string().min(1),
  source: sourceSchema,
  register: z.number().int().nonnegative(),
  value: z.number().finite(),
  scale: z.number().positive(),
  readAt: z.string().datetime().optional(),
});

export function normalizeModbus(input) {
  const parsed = modbusPayload.parse(input);
  const rawValue = parsed.value / parsed.scale;
  return candidateSchema.parse({
    machineId: parsed.machineId,
    timestamp: parsed.readAt ?? new Date().toISOString(),
    rawValue,
    source: parsed.source,
    quality: 'GOOD',
  });
}

const mqttPayloadSchema = z
  .object({
    machineId: z.string().min(1),
    timestamp: z.union([z.string().datetime(), z.date()]),
    rawValue: z.union([z.number().finite(), z.null()]),
  })
  .strict();

export function normalizeMqtt(topic, rawBody) {
  let body;
  if (typeof rawBody === 'string') {
    try {
      body = JSON.parse(rawBody);
    } catch {
      throw new Error('Payload MQTT bukan JSON yang valid');
    }
  } else {
    body = rawBody;
  }

  const topicParts = topic.split('/');
  const topicMachineId = topicParts[2];

  const parsed = mqttPayloadSchema.parse(body);
  const machineId = parsed.machineId ?? topicMachineId;

  return candidateSchema.parse({
    machineId,
    timestamp: parsed.timestamp,
    rawValue: parsed.rawValue,
    source: 'mqtt',
    quality: parsed.rawValue == null ? 'BAD' : 'GOOD',
    validationNote: parsed.rawValue == null ? 'Payload MQTT tanpa nilai' : undefined,
  });
}

export const normalizer = { normalizeModbus, normalizeMqtt };
