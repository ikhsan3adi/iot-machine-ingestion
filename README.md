# Purwarupa Ingestion Data Mesin

Purwarupa untuk menerima data dari mesin, mengubahnya ke satu bentuk internal, mengklasifikasikan status mesin, lalu menyimpannya ke TimescaleDB. Sumber data yang didukung: Modbus TCP, Modbus RTU, dan MQTT. Semua sumber bermuara ke satu tabel dan satu alur klasifikasi.

Dokumen ini menjelaskan cara menjalankan, mengonfigurasi, dan menguji purwarupa. Model data mengikuti kesepakatan simulasi: satu nilai numerik fluktuatif tanpa satuan, bukan suhu, tekanan, atau RPM. Rentang status di bawah adalah aturan simulasi, bukan kalibrasi mesin sebenarnya.

## Model Data

Setiap adapter mengubah data masuk ke bentuk internal berikut:

```json
{
  "machineId": "M001",
  "timestamp": "2026-11-30T08:00:00.000Z",
  "rawValue": 2.5,
  "source": "modbus_tcp",
  "quality": "GOOD"
}
```

Status diturunkan dari `rawValue` memakai aturan di tabel `status_rules`, bukan di-hardcode di kode.

| Rentang `rawValue`    | `status_code`       | Label               |
| --------------------- | ------------------- | ------------------- |
| `0`                   | `BREAKDOWN_MCB_OFF` | Breakdown / MCB Off |
| `1.1` sampai `2.0`    | `STANDBY_OFF`       | Standby Off         |
| `2.1` sampai `3.0`    | `STANDBY_ON`        | Standby On          |
| `3.1` sampai `4.0`    | `RUN_WARMING_UP`    | Run Warming Up      |
| `4.1` sampai `6.0`    | `RUN_LOADING_WORK`  | Run Loading Work    |
| di luar semua rentang | `UNKNOWN`           | Unknown / Unmapped  |
| data tidak valid      | `INVALID`           | Invalid             |

Batas atas dan bawah inklusif. Nilai `1.0`, `6.1`, nilai negatif, dan celah antar rentang menjadi `UNKNOWN`. Nilai `0` tetap berarti `BREAKDOWN_MCB_OFF`, bukan `OFFLINE`.

Tiga hal yang perlu dibedakan:

- `rawValue` belum punya satuan. Jangan menambahkan satuan.
- `OFFLINE` adalah status koneksi, bukan status mesin. Disimpan terpisah di tabel `machine_connection_state`.
- `UNKNOWN` (nilai di luar aturan) dan `INVALID` (data rusak) adalah dua hal berbeda dan tidak boleh disamakan.

## Arsitektur

```text
[Modbus TCP polling] --\
[Modbus RTU polling] ---+--> Normalizer -> Validator -> Classifier -> Writer -> TimescaleDB
[MQTT subscriber] ------/                                                     |
                                                                              v
                                                                    REST API (Fastify)
```

- Normalizer: mengubah data mentah tiap adapter ke bentuk internal.
- Validator: memeriksa timestamp dan tipe nilai dengan zod.
- Classifier: memilih aturan aktif yang cocok dan menetapkan status.
- Writer: menyimpan satu baris per data, menolak timestamp duplikat.
- Watchdog: menandai koneksi `OFFLINE` jika tidak ada data melewati batas waktu.
- API: menyajikan data terbaru, riwayat, katalog status, status koneksi, dan pengelolaan aturan.

## Prasyarat

- Docker dan Docker Compose.
- Node.js 20 atau lebih baru, dengan pnpm.
- Python 3.11 atau lebih baru, dengan uv (untuk venv simulator).
- socat, hanya jika ingin menguji jalur Modbus RTU.

## Menjalankan

Jalankan tiga bagian di terminal terpisah: infra, backend, lalu simulator.

### 1. Infra (Mosquitto dan TimescaleDB)

```bash
cd infra
docker compose up -d
docker compose ps
```

Skema di `infra/db/init.sql` dipasang ke `/docker-entrypoint-initdb.d/` sehingga dibuat saat volume database pertama kali diinisialisasi. Jika skema berubah saat development, hapus volume lama lalu nyalakan ulang:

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

Backend berjalan di `http://localhost:3000`. Cek kesehatan:

```bash
curl -s http://localhost:3000/api/health
# {"status":"ok","db":true}
```

Catatan: `@serialport/bindings-cpp` punya langkah build native. Jika `pnpm install` melewati build script, jalankan `pnpm rebuild @serialport/bindings-cpp` agar jalur RTU berfungsi.

### 3. Simulator

Simulator menjalankan server Modbus TCP di `127.0.0.1:5020`, server Modbus RTU di `/tmp/ttyV0` (opsional), dan publisher MQTT ke `factory/kinco/M001/telemetry`.

```bash
cd simulator
uv venv .venv
uv pip install -r requirements.txt

# Modbus TCP dan MQTT saja
.venv/bin/python plant_sim.py

# Tambah Modbus RTU (butuh socat, lihat bagian Simulator)
.venv/bin/python plant_sim.py --rtu
```

Setelah beberapa detik, data mulai masuk. Cek data terbaru:

```bash
curl -s "http://localhost:3000/api/latest?machine_id=M001"
```

## Konfigurasi

### Variabel lingkungan (`prototype-nodejs/.env`)

| Variabel              | Default                                                             | Keterangan                                                             |
| --------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `PORT`                | `3000`                                                              | Port API.                                                              |
| `DATABASE_URL`        | `postgres://iot_user:iot_password@localhost:5432/factory_telemetry` | Koneksi PostgreSQL. Harus cocok dengan `POSTGRES_PASSWORD` di compose. |
| `MQTT_URL`            | `mqtt://localhost:1883`                                             | Broker MQTT.                                                           |
| `MQTT_TOPIC`          | `factory/kinco/+/telemetry`                                         | Topik langganan, mendukung wildcard `+`.                               |
| `POLL_INTERVAL_MS`    | `1000`                                                              | Jeda antar polling Modbus.                                             |
| `WATCHDOG_TIMEOUT_MS` | `5000`                                                              | Batas tanpa data sebelum koneksi menjadi `OFFLINE`.                    |
| `RULE_CACHE_TTL_MS`   | `30000`                                                             | Masa cache aturan di memori.                                           |
| `ENABLE_MODBUS_TCP`   | `true`                                                              | Matikan dengan `false` untuk menonaktifkan.                            |
| `ENABLE_MODBUS_RTU`   | `true`                                                              | Matikan dengan `false` untuk menonaktifkan.                            |
| `ENABLE_MQTT`         | `true`                                                              | Matikan dengan `false` untuk menonaktifkan.                            |

`DATABASE_URL` default memakai password `iot_password`, sama dengan yang ada di `infra/docker-compose.yml`. Jika Anda mengubah `POSTGRES_PASSWORD`, ubah juga `DATABASE_URL`.

### Daftar device (`prototype-nodejs/config/devices.json`)

Alamat Modbus, skala, dan topik MQTT dibaca dari file ini. Path bisa diganti lewat variabel `DEVICES_FILE`.

```json
{
  "M001": {
    "modbus_tcp": { "host": "127.0.0.1", "port": 5020, "unit_id": 1, "register": 0, "scale": 100 },
    "modbus_rtu": { "path": "/tmp/ttyV1", "baud_rate": 9600, "unit_id": 1, "register": 0, "scale": 100 },
    "mqtt": { "topic": "factory/kinco/M001/telemetry" }
  }
}
```

Nilai register dikali `scale` saat dikirim simulator, lalu dibagi `scale` saat dibaca. Contoh: register `250` dengan `scale` 100 menjadi `rawValue` 2.5.

## API

| Method | Path                                                | Fungsi                                               |
| ------ | --------------------------------------------------- | ---------------------------------------------------- |
| GET    | `/api/health`                                       | Status proses dan koneksi database.                  |
| GET    | `/api/latest?machine_id=M001`                       | Data terakhir untuk satu mesin.                      |
| GET    | `/api/readings?machine_id=M001&from=&to=&limit=100` | Riwayat data, dengan filter waktu opsional.          |
| GET    | `/api/status-codes`                                 | Katalog status, label, severity, dan urutan.         |
| GET    | `/api/machines/:machineId/connection`               | Status koneksi (`ONLINE`/`OFFLINE`) dan `last_seen`. |
| GET    | `/api/machines/:machineId/status-rules`             | Aturan aktif yang berlaku sekarang.                  |
| PUT    | `/api/machines/:machineId/status-rules`             | Ganti seluruh aturan aktif dengan set baru.          |

Contoh respons `/api/latest`:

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

Contoh respons `/api/machines/M001/connection`:

```json
{
  "machine_id": "M001",
  "connection_state": "ONLINE",
  "last_seen": "2026-11-30T08:00:02.050Z",
  "last_error": null,
  "updated_at": "2026-11-30T08:00:02.060Z"
}
```

## Mengelola Aturan Status

Aturan disimpan di tabel `status_rules` dengan masa berlaku (`effective_from`, `effective_to`). Mengganti aturan tidak menghapus aturan lama. Aturan lama ditutup dengan `effective_to = now()`, sehingga klasifikasi data historis tetap bisa direproduksi.

Ganti aturan aktif lewat `PUT`:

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

Aturan validasi:

- `minValue` harus kurang dari atau sama dengan `maxValue`.
- `statusCode` harus ada di `status_codes` dengan `kind = 'RULE'`.
- Rentang aktif untuk mesin dan metrik yang sama tidak boleh bertumpuk. Database menolak overlap lewat constraint `EXCLUDE USING gist` (`status_rules_no_overlap`), jadi request yang bertumpuk mengembalikan error.

## Simulator

Siklus nilai yang dikirim:

```text
0 -> 1.5 -> 2.5 -> 3.5 -> 4.5 -> 5.5 -> 6.5
```

`0` sampai `5.5` memetakan lima status `RULE`. Nilai `6.5` sengaja dipakai untuk menguji `UNKNOWN`. Setelah satu siklus penuh, simulator berhenti mengirim selama 10 detik untuk menguji `OFFLINE`. Selama jeda itu, server Modbus membalas error sehingga watchdog menandai koneksi `OFFLINE`, lalu kembali `ONLINE` saat siklus berikutnya mulai.

Pilihan argumen:

```bash
.venv/bin/python plant_sim.py --help
```

| Argumen        | Default                        | Keterangan                  |
| -------------- | ------------------------------ | --------------------------- |
| `--tcp-port`   | `5020`                         | Port server Modbus TCP.     |
| `--rtu`        | nonaktif                       | Aktifkan server Modbus RTU. |
| `--rtu-port`   | `/tmp/ttyV0`                   | Port serial sisi simulator. |
| `--baud`       | `9600`                         | Baud rate RTU.              |
| `--mqtt-host`  | `localhost`                    | Host broker MQTT.           |
| `--mqtt-port`  | `1883`                         | Port broker MQTT.           |
| `--mqtt-topic` | `factory/kinco/M001/telemetry` | Topik publish.              |
| `--no-mqtt`    | nonaktif                       | Matikan publisher MQTT.     |

### Menguji Modbus RTU

Backend membaca `/tmp/ttyV1`, sedangkan simulator menulis ke `/tmp/ttyV0`. Keduanya dihubungkan oleh pasangan pseudo-terminal dari socat. Jalankan socat lebih dulu:

```bash
socat -d -d pty,raw,echo=0,link=/tmp/ttyV0 pty,raw,echo=0,link=/tmp/ttyV1
```

Lalu jalankan simulator dengan `--rtu`. Di lingkungan tanpa sudo, socat bisa dijalankan dari binary lokal tanpa instalasi sistem.

Adapter RTU membuka port serial sekali dan membiarkannya tetap terbuka. Saat simulator sedang jeda, mesin membalas exception 4 (slave failure), dan adapter hanya mencatatnya lalu mencoba lagi tanpa menutup port. Menutup lalu membuka ulang port pada setiap error membuat framing RTU lepas sinkron dan memicu `Timed out` berulang, jadi hal itu dihindari.

## Pengujian

Tes unit mencakup validator, normalizer, dan classifier, termasuk nilai batas tiap rentang.

```bash
cd prototype-nodejs
pnpm test
```

Cakupan tes:

- Classifier: `0`, batas tiap rentang (`1.1`, `2.0`, `2.1`, `3.0`, `3.1`, `4.0`, `4.1`, `6.0`), nilai di celah (`1.0`, `6.1`, `1.05`, `2.05`), nilai negatif, dan `null`.
- Normalizer: pembagian skala Modbus, payload MQTT, `rawValue` null, dan penolakan field asing.
- Validator: timestamp tidak valid, source tidak dikenal, tipe nilai salah, dan bentuk aturan.

Uji end-to-end manual: jalankan infra, backend, dan simulator, lalu pastikan `GET /api/latest` mengembalikan status yang benar, `GET /api/machines/M001/connection` berubah `ONLINE`/`OFFLINE` saat simulator berhenti, dan `PUT /api/machines/M001/status-rules` menolak rentang bertumpuk.

## Troubleshooting

- Port `5020`, `3000`, `1883`, atau `5432` sudah dipakai. Hentikan proses yang menempati port, atau ubah port di config dan compose.
- Backend gagal koneksi database. Pastikan `docker compose ps` menunjukkan `iot-timescaledb` sehat dan `DATABASE_URL` cocok dengan `POSTGRES_PASSWORD`.
- Skema tidak berubah setelah mengedit `init.sql`. Init hanya berjalan pada volume baru. Jalankan `docker compose down -v` lalu `docker compose up -d`.
- Modbus RTU terus `Timed out` (pada operasi normal ini tidak terjadi). Pastikan socat berjalan, `/tmp/ttyV0` dan `/tmp/ttyV1` ada, dan simulator dijalankan dengan `--rtu`.
- MQTT ditolak dengan `Invalid ISO datetime`. Timestamp harus berakhir `Z`, misalnya `2026-11-30T08:00:00.000Z`, bukan offset seperti `+00:00`.
- Data tidak muncul. Cek log backend. Timestamp duplikat untuk mesin yang sama ditolak dengan sengaja (`UNIQUE (machine_id, time)`).

## Cakupan dan Asumsi

| Hal                              | Status             | Catatan                                 |
| -------------------------------- | ------------------ | --------------------------------------- |
| Timestamp dan satu nilai numerik | Terverifikasi      |                                         |
| Rentang lima status              | Aturan simulasi    | Bukan kalibrasi akhir.                  |
| Satuan `rawValue`                | Belum diketahui    | Jangan menambahkan satuan.              |
| Protokol dan payload Kinco M-IoT | Belum diverifikasi | Modbus dan MQTT di sini hanya simulasi. |
| Register Modbus dan topik MQTT   | Simulasi           | Bukan spesifikasi perangkat.            |
| Dashboard dan notifikasi         | Di luar cakupan    | Fase lanjutan.                          |
