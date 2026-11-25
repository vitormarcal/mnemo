#!/bin/sh
set -eu
if podman container exists mnemo-postgres; then
    podman start mnemo-postgres
else
    podman run --detach --name mnemo-postgres \
        --publish 127.0.0.1:54329:5432 \
        --env POSTGRES_USER=mnemo \
        --env POSTGRES_PASSWORD=mnemo_dev \
        --env POSTGRES_DB=mnemo \
        --volume mnemo-postgres-data:/var/lib/postgresql/data \
        --health-cmd 'pg_isready -U mnemo -d mnemo' \
        --health-interval 2s \
        docker.io/library/postgres:17-alpine
fi
