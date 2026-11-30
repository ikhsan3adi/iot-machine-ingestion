CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS machines (
    machine_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    location TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS status_codes (
    code TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    severity SMALLINT NOT NULL CHECK (severity BETWEEN 0 AND 100),
    sort_order SMALLINT NOT NULL CHECK (sort_order >= 0),
    kind TEXT NOT NULL CHECK (kind IN ('RULE', 'DERIVED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS status_rules (
    id BIGSERIAL PRIMARY KEY,
    machine_id TEXT NOT NULL REFERENCES machines(machine_id) ON DELETE CASCADE,
    metric TEXT NOT NULL DEFAULT 'raw_value',
    min_value NUMERIC NOT NULL,
    max_value NUMERIC NOT NULL,
    status_code TEXT NOT NULL REFERENCES status_codes(code),
    priority INTEGER NOT NULL DEFAULT 0 CHECK (priority >= 0),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
    effective_to TIMESTAMPTZ,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT status_rules_range CHECK (min_value <= max_value),
    CONSTRAINT status_rules_effective CHECK (effective_to IS NULL OR effective_to > effective_from),
    CONSTRAINT status_rules_unique_range UNIQUE (
        machine_id, metric, status_code, min_value, max_value, effective_from
    ),
    CONSTRAINT status_rules_no_overlap EXCLUDE USING gist (
        machine_id WITH =,
        metric WITH =,
        numrange(min_value, max_value, '[]') WITH &&,
        tstzrange(effective_from, effective_to, '[)') WITH &&
    ) WHERE (active)
);

CREATE INDEX IF NOT EXISTS idx_status_rules_lookup
    ON status_rules (machine_id, metric, active, effective_from, effective_to);

CREATE TABLE IF NOT EXISTS machine_readings (
    time TIMESTAMPTZ NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    machine_id TEXT NOT NULL REFERENCES machines(machine_id),
    raw_value NUMERIC,
    source TEXT NOT NULL,
    quality TEXT NOT NULL DEFAULT 'GOOD',
    status_code TEXT NOT NULL REFERENCES status_codes(code),
    rule_id BIGINT REFERENCES status_rules(id) ON DELETE SET NULL,
    validation_note TEXT,
    CONSTRAINT machine_readings_source CHECK (source IN ('modbus_tcp', 'modbus_rtu', 'mqtt')),
    CONSTRAINT machine_readings_quality CHECK (quality IN ('GOOD', 'BAD')),
    CONSTRAINT machine_readings_raw_value CHECK (raw_value IS NOT NULL OR status_code IN ('INVALID', 'UNKNOWN')),
    CONSTRAINT machine_readings_invalid_note CHECK (status_code <> 'INVALID' OR validation_note IS NOT NULL),
    CONSTRAINT machine_readings_unique_time UNIQUE (machine_id, time)
);

SELECT create_hypertable('machine_readings', 'time', if_not_exists => TRUE);

CREATE INDEX IF NOT EXISTS idx_machine_readings_machine_time
    ON machine_readings (machine_id, time DESC);

CREATE INDEX IF NOT EXISTS idx_machine_readings_status_time
    ON machine_readings (status_code, time DESC);

CREATE TABLE IF NOT EXISTS machine_connection_state (
    machine_id TEXT PRIMARY KEY REFERENCES machines(machine_id) ON DELETE CASCADE,
    connection_state TEXT NOT NULL DEFAULT 'OFFLINE',
    last_seen TIMESTAMPTZ,
    last_error TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT machine_connection_state_value CHECK (connection_state IN ('ONLINE', 'OFFLINE'))
);

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_machines_updated_at ON machines;
CREATE TRIGGER trg_machines_updated_at
BEFORE UPDATE ON machines
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_status_codes_updated_at ON status_codes;
CREATE TRIGGER trg_status_codes_updated_at
BEFORE UPDATE ON status_codes
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_status_rules_updated_at ON status_rules;
CREATE TRIGGER trg_status_rules_updated_at
BEFORE UPDATE ON status_rules
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_machine_connection_state_updated_at ON machine_connection_state;
CREATE TRIGGER trg_machine_connection_state_updated_at
BEFORE UPDATE ON machine_connection_state
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO machines (machine_id, name, location)
VALUES ('M001', 'Mesin Demo', 'Lantai Produksi')
ON CONFLICT (machine_id) DO NOTHING;

INSERT INTO status_codes (code, label, severity, sort_order, kind)
VALUES
    ('BREAKDOWN_MCB_OFF', 'Breakdown / MCB Off', 100, 10, 'RULE'),
    ('STANDBY_OFF', 'Standby Off', 80, 20, 'RULE'),
    ('STANDBY_ON', 'Standby On', 60, 30, 'RULE'),
    ('RUN_WARMING_UP', 'Run Warming Up', 40, 40, 'RULE'),
    ('RUN_LOADING_WORK', 'Run Loading Work', 20, 50, 'RULE'),
    ('UNKNOWN', 'Unknown / Unmapped', 0, 90, 'DERIVED'),
    ('INVALID', 'Invalid', 0, 99, 'DERIVED')
ON CONFLICT (code) DO UPDATE SET
    label = EXCLUDED.label,
    severity = EXCLUDED.severity,
    sort_order = EXCLUDED.sort_order,
    kind = EXCLUDED.kind,
    updated_at = now();

INSERT INTO status_rules (
    machine_id, metric, min_value, max_value, status_code, priority, active, effective_from, note
)
VALUES
    ('M001', 'raw_value', 0, 0, 'BREAKDOWN_MCB_OFF', 100, TRUE, '2026-08-12T00:00:00+07:00', 'Aturan simulasi awal'),
    ('M001', 'raw_value', 1.1, 2.0, 'STANDBY_OFF', 80, TRUE, '2026-08-12T00:00:00+07:00', 'Aturan simulasi awal'),
    ('M001', 'raw_value', 2.1, 3.0, 'STANDBY_ON', 60, TRUE, '2026-08-12T00:00:00+07:00', 'Aturan simulasi awal'),
    ('M001', 'raw_value', 3.1, 4.0, 'RUN_WARMING_UP', 40, TRUE, '2026-08-12T00:00:00+07:00', 'Aturan simulasi awal'),
    ('M001', 'raw_value', 4.1, 6.0, 'RUN_LOADING_WORK', 20, TRUE, '2026-08-12T00:00:00+07:00', 'Aturan simulasi awal')
ON CONFLICT (machine_id, metric, status_code, min_value, max_value, effective_from) DO UPDATE SET
    priority = EXCLUDED.priority,
    active = EXCLUDED.active,
    note = EXCLUDED.note,
    updated_at = now();

INSERT INTO machine_connection_state (machine_id, connection_state)
VALUES ('M001', 'OFFLINE')
ON CONFLICT (machine_id) DO NOTHING;
