<!-- markdown-translator:74eda3f84b7bf010ca1fdcfe5b88c6210ebacd2ffc38748f3acf5eec9718fda2 -->
# Machine Data Ingestion Prototype

A prototype that receives data from a machine, converts it into a single internal form, classifies the machine state, and stores it in TimescaleDB. Supported data sources: Modbus TCP, Modbus RTU, and MQTT. All sources feed one table and one classification flow.

This document explains how to run, configure, and test the prototype. The data model follows the simulation agreement: a single fluctuating numeric value with no unit, not temperature, pressure, or RPM. The status ranges below are simulation rules, not real machine calibration.

## Data Model

Each adapter converts incoming data into this internal form:

```json
{
  "machineId": "M001",
  "timestamp": "2026-11-30T08:00:00.000Z",
  "rawValue": 2.5,
  "source": "modbus_tcp",
  "quality": "GOOD"
}
```

Status is derived from `rawValue` using the rules in the `status_rules` table, not hardcoded in the code.

| `rawValue` range   | `status_code`       | Label               |
| ------------------ | ------------------- | ------------------- |
| `0`                | `BREAKDOWN_MCB_OFF` | Breakdown / MCB Off |
| `1.1` to `2.0`     | `STANDBY_OFF`       | Standby Off         |
| `2.1` to `3.0`     | `STANDBY_ON`        | Standby On          |
| `3.1` to `4.0`     | `RUN_WARMING_UP`    | Run Warming Up      |
| `4.1` to `6.0`     | `RUN_LOADING_WORK`  | Run Loading Work    |
| outside all ranges | `UNKNOWN`           | Unknown / Unmapped  |
| invalid data       | `INVALID`           | Invalid             |

Upper and lower bounds are inclusive. `1.0`, `6.1`, negative values, and gaps between ranges become `UNKNOWN`. A value of `0` still means `BREAKDOWN_MCB_OFF`, not `OFFLINE`.

Three things to distinguish:

- `rawValue` has no unit yet. Do not add units.
- `OFFLINE` is the connection state, not the machine state. It is stored separately in the `machine_connection_state` table.
- `UNKNOWN` (value outside the rules) and `INVALID` (corrupt data) are different and must not be conflated.

## Architecture

```text
[Modbus TCP polling] --\
[Modbus RTU polling] ---+--> Normalizer -> Validator -> Classifier -> Writer -> TimescaleDB
[MQTT subscriber] ------/                                                     |
                                                                              v
                                                                    REST API (Fastify)
```

- Normalizer: converts each adapter's raw data into the internal form.
- Validator: checks the timestamp and value type with zod.
- Classifier: selects the matching active rule and assigns the status.
- Writer: stores one row per reading and rejects duplicate timestamps.
- Watchdog: marks the connection `OFFLINE` when no data arrives within the time limit.
- API: serves the latest data, history, status catalogue, connection status, and rule management.

## Prerequisites

- Docker and Docker Compose.
- Node.js 20 or newer, with pnpm.
- Python 3.11 or newer, with uv (for the simulator venv).
- socat, only if you want to test the Modbus RTU path.

## Running

Run the three parts in separate terminals: infra, backend, then simulator.

### 1. Infra (Mosquitto and TimescaleDB)

```bash
cd infra
docker compose up -d
docker compose ps
```

The schema in `infra/db/init.sql` is mounted into `/docker-entrypoint-initdb.d/`, so it is created when the database volume is first initialized. If the schema changes during development, remove the old volume and start again:

```bash
docker compose down -v
docker compose up -d
```

### 2. Backend

```bash
cd prototype-nodejs
cp .env.example .env
pnpm install
pnpm start
```

The backend runs at `http://localhost:3000`. Check its health:

```bash
curl -s http://localhost:3000/api/health
# {"status":"ok","db":true}
```

Note: `@serialport/bindings-cpp` has native build steps. If `pnpm install` skips the build script, run `pnpm rebuild @serialport/bindings-cpp` so the RTU path works.

### 3. Simulator

The simulator runs a Modbus TCP server on `127.0.0.1:5020`, an optional Modbus RTU server on `/tmp/ttyV0`, and an MQTT publisher to `factory/kinco/M001/telemetry`.

```bash
cd simulator
uv venv .venv
uv pip install -r requirements.txt

# Modbus TCP and MQTT only
.venv/bin/python plant_sim.py

# Add Modbus RTU (needs socat, see the Simulator section)
.venv/bin/python plant_sim.py --rtu
```

After a few seconds, data starts arriving. Check the latest reading:

```bash
curl -s "http://localhost:3000/api/latest?machine_id=M001"
```

## Configuration

### Environment variables (`prototype-nodejs/.env`)

| Variable              | Default                                                             | Description                                                       |
| --------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `PORT`                | `3000`                                                              | API port.                                                         |
| `DATABASE_URL`        | `postgres://iot_user:iot_password@localhost:5432/factory_telemetry` | PostgreSQL connection. Must match `POSTGRES_PASSWORD` in compose. |
| `MQTT_URL`            | `mqtt://localhost:1883`                                             | MQTT broker.                                                      |
| `MQTT_TOPIC`          | `factory/kinco/+/telemetry`                                         | Subscription topic, supports the `+` wildcard.                    |
| `POLL_INTERVAL_MS`    | `1000`                                                              | Delay between Modbus polls.                                       |
| `WATCHDOG_TIMEOUT_MS` | `5000`                                                              | Time without data before the connection becomes `OFFLINE`.        |
| `RULE_CACHE_TTL_MS`   | `30000`                                                             | How long rules are cached in memory.                              |
| `ENABLE_MODBUS_TCP`   | `true`                                                              | Set to `false` to disable.                                        |
| `ENABLE_MODBUS_RTU`   | `true`                                                              | Set to `false` to disable.                                        |
| `ENABLE_MQTT`         | `true`                                                              | Set to `false` to disable.                                        |

`DATABASE_URL` defaults to the password `iot_password`, the same as in `infra/docker-compose.yml`. If you change `POSTGRES_PASSWORD`, change `DATABASE_URL` too.

### Device list (`prototype-nodejs/config/devices.json`)

Modbus addresses, scale, and MQTT topics are read from this file. The path can be changed with the `DEVICES_FILE` variable.

```json
{
  "M001": {
    "modbus_tcp": { "host": "127.0.0.1", "port": 5020, "unit_id": 1, "register": 0, "scale": 100 },
    "modbus_rtu": { "path": "/tmp/ttyV1", "baud_rate": 9600, "unit_id": 1, "register": 0, "scale": 100 },
    "mqtt": { "topic": "factory/kinco/M001/telemetry" }
  }
}
```

The register value is multiplied by `scale` when the simulator sends it, then divided by `scale` when it is read. Example: register `250` with `scale` 100 becomes `rawValue` 2.5.

## API

| Method | Path                                                | Purpose                                                 |
| ------ | --------------------------------------------------- | ------------------------------------------------------- |
| GET    | `/api/health`                                       | Process and database connection status.                 |
| GET    | `/api/latest?machine_id=M001`                       | Latest reading for one machine.                         |
| GET    | `/api/readings?machine_id=M001&from=&to=&limit=100` | Reading history, with optional time filters.            |
| GET    | `/api/status-codes`                                 | Status catalogue with label, severity, and order.       |
| GET    | `/api/machines/:machineId/connection`               | Connection status (`ONLINE`/`OFFLINE`) and `last_seen`. |
| GET    | `/api/machines/:machineId/status-rules`             | Rules currently in effect.                              |
| PUT    | `/api/machines/:machineId/status-rules`             | Replace all active rules with a new set.                |

Example `/api/latest` response:

```json
{
  "time": "2026-11-30T08:00:02.000Z",
  "received_at": "2026-11-30T08:00:02.050Z",
  "machine_id": "M001",
  "raw_value": "2.5",
  "source": "modbus_tcp",
  "quality": "GOOD",
  "status_code": "STANDBY_ON",
  "status_label": "Standby On",
  "rule_id": "3",
  "validation_note": null
}
```

Example `/api/machines/M001/connection` response:

```json
{
  "machine_id": "M001",
  "connection_state": "ONLINE",
  "last_seen": "2026-11-30T08:00:02.050Z",
  "last_error": null,
  "updated_at": "2026-11-30T08:00:02.060Z"
}
```

## Managing Status Rules

Rules are stored in the `status_rules` table with an effective period (`effective_from`, `effective_to`). Replacing rules does not delete the old ones. The old rules are closed with `effective_to = now()`, so historical data classification stays reproducible.

Replace the active rules with `PUT`:

```bash
curl -s -X PUT http://localhost:3000/api/machines/M001/status-rules \
  -H 'Content-Type: application/json' \
  -d '{
    "rules": [
      { "minValue": 0,   "maxValue": 0,   "statusCode": "BREAKDOWN_MCB_OFF", "priority": 100 },
      { "minValue": 1.1, "maxValue": 2.0, "statusCode": "STANDBY_OFF",       "priority": 80 },
      { "minValue": 2.1, "maxValue": 3.0, "statusCode": "STANDBY_ON",        "priority": 60 },
      { "minValue": 3.1, "maxValue": 4.0, "statusCode": "RUN_WARMING_UP",    "priority": 40 },
      { "minValue": 4.1, "maxValue": 6.0, "statusCode": "RUN_LOADING_WORK",  "priority": 20 }
    ]
  }'
```

Validation rules:

- `minValue` must be less than or equal to `maxValue`.
- `statusCode` must exist in `status_codes` with `kind = 'RULE'`.
- Active ranges for the same machine and metric must not overlap. The database rejects overlaps through the `EXCLUDE USING gist` constraint (`status_rules_no_overlap`), so overlapping requests return an error.

## Simulator

The value cycle it sends:

```text
0 -> 1.5 -> 2.5 -> 3.5 -> 4.5 -> 5.5 -> 6.5
```

`0` through `5.5` map to the five `RULE` statuses. The value `6.5` is used on purpose to test `UNKNOWN`. After one full cycle, the simulator stops sending for 10 seconds to test `OFFLINE`. During that pause the Modbus server returns an error, so the watchdog marks the connection `OFFLINE`, then it returns to `ONLINE` when the next cycle starts.

Argument options:

```bash
.venv/bin/python plant_sim.py --help
```

| Argument       | Default                        | Description                   |
| -------------- | ------------------------------ | ----------------------------- |
| `--tcp-port`   | `5020`                         | Modbus TCP server port.       |
| `--rtu`        | disabled                       | Enable the Modbus RTU server. |
| `--rtu-port`   | `/tmp/ttyV0`                   | Simulator side serial port.   |
| `--baud`       | `9600`                         | RTU baud rate.                |
| `--mqtt-host`  | `localhost`                    | MQTT broker host.             |
| `--mqtt-port`  | `1883`                         | MQTT broker port.             |
| `--mqtt-topic` | `factory/kinco/M001/telemetry` | Publish topic.                |
| `--no-mqtt`    | disabled                       | Turn off the MQTT publisher.  |

### Testing Modbus RTU

The backend reads `/tmp/ttyV1`, while the simulator writes to `/tmp/ttyV0`. A socat pseudo-terminal pair connects the two. Start socat first:

```bash
socat -d -d pty,raw,echo=0,link=/tmp/ttyV0 pty,raw,echo=0,link=/tmp/ttyV1
```

Then run the simulator with `--rtu`. In environments without sudo, socat can run from a local binary without a system install.

The RTU adapter opens the serial port once and keeps it open. While the simulator is paused, the machine replies with exception 4 (slave failure), and the adapter only logs it and retries without closing the port. Closing and reopening the port on every error desyncs RTU framing and triggers repeated `Timed out`, so it is avoided.

## Testing

Unit tests cover the validator, normalizer, and classifier, including the boundary values of each range.

```bash
cd prototype-nodejs
pnpm test
```

Test coverage:

- Classifier: `0`, each range boundary (`1.1`, `2.0`, `2.1`, `3.0`, `3.1`, `4.0`, `4.1`, `6.0`), gap values (`1.0`, `6.1`, `1.05`, `2.05`), negative values, and `null`.
- Normalizer: Modbus scale division, MQTT payload, `rawValue` null, and rejection of unknown fields.
- Validator: invalid timestamp, unknown source, wrong value type, and rule shape.

Manual end-to-end test: run infra, backend, and simulator, then confirm `GET /api/latest` returns the correct status, `GET /api/machines/M001/connection` switches `ONLINE`/`OFFLINE` when the simulator stops, and `PUT /api/machines/M001/status-rules` rejects overlapping ranges.

## Troubleshooting

- Port `5020`, `3000`, `1883`, or `5432` is already in use. Stop the process using the port, or change the port in the config and compose.
- The backend cannot connect to the database. Make sure `docker compose ps` shows `iot-timescaledb` healthy and `DATABASE_URL` matches `POSTGRES_PASSWORD`.
- The schema does not change after editing `init.sql`. Init only runs on a new volume. Run `docker compose down -v` then `docker compose up -d`.
- Modbus RTU keeps logging `Timed out` (this does not happen in normal operation). Make sure socat is running, `/tmp/ttyV0` and `/tmp/ttyV1` exist, and the simulator is run with `--rtu`.
- MQTT is rejected with `Invalid ISO datetime`. The timestamp must end with `Z`, for example `2026-11-30T08:00:00.000Z`, not an offset like `+00:00`.
- Data does not appear. Check the backend logs. Duplicate timestamps for the same machine are rejected on purpose (`UNIQUE (machine_id, time)`).

## Scope and Assumptions

| Item                             | Status           | Notes                                     |
| -------------------------------- | ---------------- | ----------------------------------------- |
| Timestamp and one numeric value  | Verified         |                                           |
| Five status ranges               | Simulation rules | Not final calibration.                    |
| Unit of `rawValue`               | Not yet known    | Do not add units.                         |
| Kinco M-IoT protocol and payload | Unverified       | Modbus and MQTT here are simulation only. |
| Modbus registers and MQTT topics | Simulation       | Not device specifications.                |
| Dashboard and notifications      | Out of scope     | Later phase.                              |
