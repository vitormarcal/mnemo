# syntax=docker/dockerfile:1
ARG RUST_VERSION=1.100.0
ARG PYTHON_VERSION=3.13.18
ARG UV_VERSION=0.13.10

FROM ghcr.io/astral-sh/uv:${UV_VERSION} AS uv
FROM rust:${RUST_VERSION}-slim-bookworm AS rust-toolchain

FROM python:${PYTHON_VERSION}-slim-bookworm AS python-base
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libgcc-s1 ffmpeg \
    && rm -rf /var/lib/apt/lists/*

FROM python-base AS python-dependencies
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy
COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-install-project

FROM rust-toolchain AS rust-build
WORKDIR /app
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
COPY web/ web/
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/app/target,sharing=locked \
    cargo build --locked --release \
    && install -D target/release/mnemo /out/mnemo

# Development: native Rust/Python tools, debug binary and source for container tests.
FROM python-dependencies AS development
RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential pkg-config procps \
    && rm -rf /var/lib/apt/lists/*
COPY --from=rust-toolchain /usr/local/cargo /usr/local/cargo
COPY --from=rust-toolchain /usr/local/rustup /usr/local/rustup
ENV PATH="/usr/local/cargo/bin:/app/.venv/bin:${PATH}" \
    CARGO_HOME=/usr/local/cargo \
    RUSTUP_HOME=/usr/local/rustup
RUN --mount=type=cache,target=/root/.cache/uv uv sync --locked --no-install-project
COPY Cargo.toml Cargo.lock ./
COPY src/ src/
COPY web/ web/
RUN --mount=type=cache,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,target=/app/target,sharing=locked \
    cargo build --locked \
    && install -D target/debug/mnemo /usr/local/bin/mnemo
COPY backend/ backend/
COPY tests/ tests/
RUN groupadd --gid 10001 mnemo \
    && useradd --uid 10001 --gid mnemo --create-home mnemo \
    && mkdir -p /data /backups /home/mnemo/.cargo /app/target \
    && chown -R mnemo:mnemo /app /data /backups /home/mnemo
ENV CARGO_HOME=/home/mnemo/.cargo \
    MNEMO_BIND=0.0.0.0:3000 \
    MNEMO_DATA_DIR=/data \
    MNEMO_BACKUP_DIR=/backups \
    MNEMO_PYTHON=/app/.venv/bin/python
USER mnemo
EXPOSE 3000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:3000/ready', timeout=2).read()"]
CMD ["/usr/local/bin/mnemo"]

# Default build: only Python, locked runtime dependencies, adapter and release binary.
FROM python-base AS runtime
WORKDIR /app
COPY --from=python-dependencies /app/.venv /app/.venv
COPY --from=rust-build /out/mnemo /usr/local/bin/mnemo
COPY backend/__init__.py backend/content.py backend/library.py backend/playlist.py backend/audio_library.py backend/visual_library.py backend/worker.py backend/backups.py backend/errors.py backend/transfers.py backend/scheduler.py backend/speech.py /app/backend/
RUN groupadd --gid 10001 mnemo \
    && useradd --uid 10001 --gid mnemo --create-home mnemo \
    && mkdir -p /data /backups \
    && chown mnemo:mnemo /data /backups
ENV MNEMO_BIND=0.0.0.0:3000 \
    MNEMO_DATA_DIR=/data \
    MNEMO_BACKUP_DIR=/backups \
    MNEMO_PYTHON=/app/.venv/bin/python
USER mnemo
EXPOSE 3000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:3000/ready', timeout=2).read()"]
CMD ["/usr/local/bin/mnemo"]
