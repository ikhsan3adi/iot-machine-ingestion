"""Simulator pabrik untuk prototype ingestion.

Menyimulasikan tiga sumber sekaligus:
- Modbus TCP di 127.0.0.1:5020 (default)
- Modbus RTU di /tmp/ttyV0 (perlu socat; backend membaca /tmp/ttyV1)
- MQTT ke broker Mosquitto (topik factory/kinco/M001/telemetry)

Nilai register internal mengikuti siklus status pemilik proyek:
0 -> BREAKDOWN_MCB_OFF, 1.5 -> STANDBY_OFF, 2.5 -> STANDBY_ON,
3.5 -> RUN_WARMING_UP, 4.5 dan 5.5 -> RUN_LOADING_WORK, 6.5 -> UNKNOWN.
Setelah satu siklus penuh, TCP dan MQTT berhenti mengirim sementara untuk
menguji watchdog OFFLINE. RTU terus berjalan.

Dependensi: pymodbus, paho-mqtt. Jalankan:
    .venv/bin/python plant_sim.py [--tcp-port 5020] [--rtu]
"""

import argparse
import asyncio
import datetime
import json
import logging
import signal

import paho.mqtt.client as mqtt
from pymodbus.constants import ExcCodes
from pymodbus.server import ModbusSerialServer, ModbusTcpServer
from pymodbus.simulator import DataType, SimData, SimDevice

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
log = logging.getLogger("plant_sim")

CYCLE = [
    (0.0, "BREAKDOWN_MCB_OFF"),
    (1.5, "STANDBY_OFF"),
    (2.5, "STANDBY_ON"),
    (3.5, "RUN_WARMING_UP"),
    (4.5, "RUN_LOADING_WORK"),
    (5.5, "RUN_LOADING_WORK"),
    (6.5, "UNKNOWN"),
]
STEP_SECONDS = 2.0
PAUSE_SECONDS = 10.0


class Plant:
    def __init__(self, args):
        self.args = args
        self.cycle_index = 0
        self.paused = False
        self.state = 0.0
        self.label = "UNKNOWN"
        self.scaled_state = 0

    def advance(self):
        if self.paused:
            return
        if self.cycle_index >= len(CYCLE):
            self.paused = True
            return
        raw_value, label = CYCLE[self.cycle_index]
        self.cycle_index += 1
        self.state = raw_value
        self.label = label
        self.scaled_state = int(round(raw_value * 100))
        log.info("state: %.1f (%s)", raw_value, label)

    def make_action(self, scaled=None):
        async def action(fc, start_address, addr, count, cur, setvals):
            if self.paused:
                return ExcCodes.DEVICE_FAILURE
            value = int(self.scaled_state)
            cur[:] = [value] * len(cur)
            return None

        return action

    async def serve_modbus_tcp(self):
        sd = SimData(address=0, count=32, values=0, datatype=DataType.REGISTERS)
        dev = SimDevice(id=1, simdata=[sd], action=self.make_action())
        server = ModbusTcpServer(dev, address=("127.0.0.1", self.args.tcp_port))
        log.info("Modbus TCP di 127.0.0.1:%s", self.args.tcp_port)
        await server.serve_forever()

    async def serve_modbus_rtu(self):
        sd = SimData(address=0, count=32, values=0, datatype=DataType.REGISTERS)
        dev = SimDevice(id=1, simdata=[sd], action=self.make_action())
        while not self.args.stop:
            try:
                server = ModbusSerialServer(
                    dev,
                    port=self.args.rtu_port,
                    timeout=0.5,
                    baudrate=self.args.baud,
                )
                log.info("Modbus RTU di %s", self.args.rtu_port)
                await server.serve_forever()
            except Exception as exc:  # pragma: no cover
                log.warning("RTU server gagal, coba lagi: %s", exc)
                await asyncio.sleep(1)
        await asyncio.sleep(0.1)

    async def run_mqtt(self):
        client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
        connected = asyncio.Event()

        def on_connect(client_impl, userdata, flags, reason_code, properties):
            connected.set()
            log.info("MQTT terhubung")

        def on_disconnect(client_impl, userdata, flags, reason_code, properties):
            connected.clear()

        client.on_connect = on_connect
        client.on_disconnect = on_disconnect

        try:
            client.connect(self.args.mqtt_host, self.args.mqtt_port, 60)
        except Exception as exc:
            log.error("MQTT connect gagal: %s", exc)
            return
        client.loop_start()
        try:
            await asyncio.wait_for(connected.wait(), timeout=5)
        except asyncio.TimeoutError:
            log.warning("MQTT tidak terhubung dalam 5 detik")

        last = None
        while not self.args.stop:
            if self.paused:
                await asyncio.sleep(0.5)
                continue
            scaled = self.scaled_state
            if scaled != last:
                last = scaled
                payload = {
                    "machineId": "M001",
                    "timestamp": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ"),
                    "rawValue": scaled / 100,
                }
                client.publish(self.args.mqtt_topic, json.dumps(payload))
                log.info("MQTT publish %.1f", scaled / 100)
            await asyncio.sleep(0.5)

    async def run(self):
        self.advance()
        tasks = [asyncio.create_task(self.serve_modbus_tcp())]
        if self.args.rtu:
            tasks.append(asyncio.create_task(self.serve_modbus_rtu()))
        if not self.args.no_mqtt:
            tasks.append(asyncio.create_task(self.run_mqtt()))

        while not self.args.stop:
            await asyncio.sleep(STEP_SECONDS)
            self.advance()
            if self.paused:
                log.info("paused %s detik", PAUSE_SECONDS)
                await asyncio.sleep(PAUSE_SECONDS)
                self.cycle_index = 0
                self.paused = False
                self.advance()

        for task in tasks:
            task.cancel()


def parse_args():
    parser = argparse.ArgumentParser(description="Simulator pabrik (Modbus TCP/RTU + MQTT)")
    parser.add_argument("--tcp-port", type=int, default=5020)
    parser.add_argument("--rtu-port", default="/tmp/ttyV0")
    parser.add_argument("--baud", type=int, default=9600)
    parser.add_argument("--mqtt-host", default="localhost")
    parser.add_argument("--mqtt-port", type=int, default=1883)
    parser.add_argument("--mqtt-topic", default="factory/kinco/M001/telemetry")
    parser.add_argument("--rtu", action="store_true")
    parser.add_argument("--no-mqtt", action="store_true")
    return parser.parse_args()


def main():
    args = parse_args()
    args.stop = False
    plant = Plant(args)

    def handler(sig, frame):
        args.stop = True

    signal.signal(signal.SIGINT, handler)
    signal.signal(signal.SIGTERM, handler)

    try:
        asyncio.run(plant.run())
    except KeyboardInterrupt:
        pass
    finally:
        log.info("simulator berhenti")


if __name__ == "__main__":
    main()
