import { config } from './config.js';
import { logger } from './logger.js';
import { pool } from './db.js';
import { pollModbusTcp, pollModbusRtu } from './adapters/modbus.js';
import { startMqttSubscriber } from './adapters/mqtt.js';
import { ingest, watchdog } from './service.js';
import { buildApp } from './app.js';

async function main() {
  try {
    await pool.query('SELECT 1');
    logger.info('Koneksi database OK');
  } catch (err) {
    logger.error('Gagal koneksi database', { error: err.message });
    process.exit(1);
  }

  const app = buildApp();
  await app.listen({ port: config.port, host: '0.0.0.0' });
  logger.info('API berjalan', { port: config.port });

  const deviceIds = Object.keys(config.devices);
  const workers = [];

  for (const machineId of deviceIds) {
    const device = config.devices[machineId];
    const modbusTcpConfig = device.modbus_tcp;
    if (config.enableModbusTcp && modbusTcpConfig) {
      workers.push(
        pollModbusTcp({ ...modbusTcpConfig, machineId }, ingest).catch((err) => {
          logger.error('Worker Modbus TCP berhenti', { machineId, error: err.message });
        })
      );
    }

    const modbusRtuConfig = device.modbus_rtu;
    if (config.enableModbusRtu && modbusRtuConfig) {
      workers.push(
        pollModbusRtu({ ...modbusRtuConfig, machineId }, ingest).catch((err) => {
          logger.error('Worker Modbus RTU berhenti', { machineId, error: err.message });
        })
      );
    }
  }

  if (config.enableMqtt) {
    startMqttSubscriber(ingest);
  }

  const watchdogTimer = setInterval(async () => {
    for (const machineId of deviceIds) {
      try {
        await watchdog(machineId);
      } catch (err) {
        logger.error('Watchdog gagal', { machineId, error: err.message });
      }
    }
  }, 1000);

  config.stop = false;

  const shutdown = async (signal) => {
    logger.info('Menerima sinyal shutdown', { signal });
    config.stop = true;
    clearInterval(watchdogTimer);
    try {
      await app.close();
    } catch {
      // server sudah berhenti
    }
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await Promise.all(workers);
}

main().catch((err) => {
  logger.error('Error tidak tertangani', { error: err.message, stack: err.stack });
  process.exit(1);
});
