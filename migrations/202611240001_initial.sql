CREATE TABLE items (
    id UUID PRIMARY KEY,
    external_id TEXT UNIQUE CHECK (length(external_id) BETWEEN 1 AND 200),
    content JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE study_policies (
    learner_id TEXT PRIMARY KEY CHECK (length(learner_id) BETWEEN 1 AND 200),
    desired_retention REAL NOT NULL CHECK (desired_retention BETWEEN 0.7 AND 0.99),
    maximum_interval_days INTEGER NOT NULL CHECK (maximum_interval_days BETWEEN 1 AND 36500),
    again_delay_seconds INTEGER NOT NULL CHECK (again_delay_seconds BETWEEN 60 AND 86400),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0)
);

CREATE TABLE enrollments (
    id UUID PRIMARY KEY,
    learner_id TEXT NOT NULL CHECK (length(learner_id) BETWEEN 1 AND 200),
    item_id UUID NOT NULL REFERENCES items(id),
    memory JSONB,
    next_review_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_review_at TIMESTAMPTZ,
    version BIGINT NOT NULL DEFAULT 0 CHECK (version >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (learner_id, item_id)
);
CREATE INDEX enrollments_queue ON enrollments (learner_id, next_review_at, id);

CREATE TABLE reviews (
    id UUID PRIMARY KEY,
    enrollment_id UUID NOT NULL REFERENCES enrollments(id),
    version BIGINT NOT NULL CHECK (version > 0),
    idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) BETWEEN 1 AND 200),
    request JSONB NOT NULL,
    response JSONB NOT NULL,
    before_state JSONB NOT NULL,
    after_state JSONB NOT NULL,
    policy JSONB NOT NULL,
    engine TEXT NOT NULL,
    reviewed_at TIMESTAMPTZ NOT NULL,
    UNIQUE (enrollment_id, version)
);
