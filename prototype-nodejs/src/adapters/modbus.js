import ModbusRTU from 'modbus-serial';
import { config } from '../config.js';
import { logger } from '../logger.js';

async function readRegister(client, register) {
  const readRegisters = await client.readHoldingRegisters(register, 1);
  return readRegisters.data[0];
}

export async function pollModbusTcp(deviceConfig, ingest) {
  const client = new ModbusRTU();
  client.setID(deviceConfig.unit_id ?? 1);
  client.setTimeout(1000);

  let failures = 0;
  while (!config.stop) {
    try {
      if (!client.isOpen) {
        await client.connectTCP(deviceConfig.host, { port: deviceConfig.port });
        logger.info('Modbus TCP terhubung', { machineId: deviceConfig.machineId });
      }
      const value = await readRegister(client, deviceConfig.register ?? 0);
      const timestamp = new Date().toISOString();
      const result = await ingest({
        machineId: deviceConfig.machineId,
        timestamp,
        rawValue: value / deviceConfig.scale,
        source: 'modbus_tcp',
        quality: 'GOOD',
      });
      if (!result.accepted) {
        logger.warn('Data Modbus TCP ditolak', { machineId: deviceConfig.machineId, reason: result.reason });
      }
      failures = 0;
    } catch (err) {
      failures += 1;
      const deviceReplied = /Modbus exception/.test(err.message ?? '');
      if (!deviceReplied) {
        try {
          client.close();
        } catch {
          // koneksi sudah lepas
        }
      }
      const log = failures === 1 ? logger.warn : logger.debug;
      log(deviceReplied ? 'Modbus TCP membalas exception' : 'Koneksi Modbus TCP terputus', {
        machineId: deviceConfig.machineId,
        error: err.message,
        failures,
      });
    }
    await sleep(config.pollIntervalMs);
  }
  try {
    client.close();
  } catch {
    // tidak perlu ditutup dua kali
  }
}

export async function pollModbusRtu(deviceConfig, ingest) {
  const client = new ModbusRTU();
  client.setID(deviceConfig.unit_id ?? 1);
  client.setTimeout(2000);

  let failures = 0;
  while (!config.stop) {
    try {
      if (!client.isOpen) {
        await client.connectRTUBuffered(deviceConfig.path, {
          baudRate: deviceConfig.baud_rate ?? 9600,
          dataBits: 8,
          parity: 'none',
          stopBits: 1,
        });
        logger.info('Modbus RTU terhubung', { machineId: deviceConfig.machineId, path: deviceConfig.path });
      }
      const value = await readRegister(client, deviceConfig.register ?? 0);
      const timestamp = new Date().toISOString();
      const result = await ingest({
        machineId: deviceConfig.machineId,
        timestamp,
        rawValue: value / deviceConfig.scale,
        source: 'modbus_rtu',
        quality: 'GOOD',
      });
      if (!result.accepted) {
        logger.warn('Data Modbus RTU ditolak', { machineId: deviceConfig.machineId, reason: result.reason });
      }
      failures = 0;
    } catch (err) {
      failures += 1;
      const deviceReplied = /Modbus exception/.test(err.message ?? '');
      const log = failures === 1 ? logger.warn : logger.debug;
      log(deviceReplied ? 'Modbus RTU membalas exception' : 'Baca Modbus RTU gagal', {
        machineId: deviceConfig.machineId,
        error: err.message,
        failures,
      });
    }
    await sleep(config.pollIntervalMs);
  }
  try {
    client.close();
  } catch {
    // tidak perlu ditutup dua kali
  }
}

export function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}
