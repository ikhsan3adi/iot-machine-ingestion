import mqtt from 'mqtt';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { normalizeMqtt } from '../normalizer.js';

export function startMqttSubscriber(ingest) {
  const client = mqtt.connect(config.mqttUrl, { reconnectPeriod: 1000 });

  client.on('connect', () => {
    logger.info('MQTT terhubung', { url: config.mqttUrl });
    client.subscribe(config.mqttTopic, { qos: 0 }, (err) => {
      if (err) logger.error('MQTT subscribe gagal', { error: err.message });
    });
  });

  client.on('message', async (topic, payload) => {
    try {
      let candidate;
      try {
        candidate = normalizeMqtt(topic, payload.toString());
      } catch (err) {
        logger.warn('Pesan MQTT tidak valid', { topic, error: err.message });
        return;
      }
      const result = await ingest(candidate);
      if (!result.accepted) {
        logger.warn('Data MQTT ditolak', { topic, reason: result.reason });
      }
    } catch (err) {
      logger.error('Kesalahan saat memproses MQTT', { topic, error: err.message });
    }
  });

  client.on('error', (err) => {
    logger.warn('MQTT error', { error: err.message });
  });

  client.on('close', () => {
    logger.info('MQTT terputus');
  });

  return client;
}
