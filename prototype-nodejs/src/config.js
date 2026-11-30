import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const devicesFile = process.env.DEVICES_FILE
  ? resolve(process.env.DEVICES_FILE)
  : join(root, 'config', 'devices.json');

const devices = JSON.parse(readFileSync(devicesFile, 'utf8'));

export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://iot_user:iot_password@localhost:5432/factory_telemetry',
  mqttUrl: process.env.MQTT_URL ?? 'mqtt://localhost:1883',
  mqttTopic: process.env.MQTT_TOPIC ?? 'factory/kinco/+/telemetry',
  pollIntervalMs: Number(process.env.POLL_INTERVAL_MS ?? 1000),
  watchdogTimeoutMs: Number(process.env.WATCHDOG_TIMEOUT_MS ?? 5000),
  ruleCacheTtlMs: Number(process.env.RULE_CACHE_TTL_MS ?? 30000),
  enableModbusTcp: process.env.ENABLE_MODBUS_TCP !== 'false',
  enableModbusRtu: process.env.ENABLE_MODBUS_RTU !== 'false',
  enableMqtt: process.env.ENABLE_MQTT !== 'false',
  devices,
};
