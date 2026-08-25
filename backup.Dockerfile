# Dedicated build for the Railway `backup` cron service.
#
# Why this exists: Railpack's default Debian image only has the "postgresql-client"
# apt package, which resolves to Debian bookworm's v15 — but production Postgres is
# v18. pg_dump refuses to dump from a server newer than itself ("server version
# mismatch"), so every on-platform cron backup has crashed before producing a dump.
# This image installs postgresql-client-18 from the official PGDG apt repo instead,
# so pg_dump's major version matches (or exceeds) the server's.
#
# Applies to the `backup` service only (via RAILWAY_DOCKERFILE_PATH=backup.Dockerfile
# set on that service) — the `web` service keeps building from Railpack as before.

FROM node:24-slim

# --- PGDG apt repo + postgresql-client-18 ---
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      curl \
      gnupg \
    && install -d /usr/share/postgresql-common/pgdg \
    && curl -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
      --fail https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-18 \
    && apt-get purge -y --auto-remove curl gnupg \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install deps first for better layer caching. Full `npm ci` (not --omit=dev):
# scripts/backup-nightly.ts imports 'dotenv/config' as its first line, and dotenv
# lives in devDependencies — omitting dev deps would make the container crash
# immediately on startup with "Cannot find module 'dotenv'". Image size doesn't
# matter for a cron job; correctness does.
COPY package.json package-lock.json ./
RUN npm ci

# App code the backup script's import graph reaches: scripts/ (entrypoint),
# src/lib/backup, src/lib/gedcom, src/lib/db, src/lib/domain (via gedcom/export),
# plus drizzle/ (migrations, for completeness/parity with other DB tooling) and
# tsconfig.json (tsx resolves the "@/*" path alias used throughout src/lib from
# this file — required for module resolution to succeed at runtime).
COPY tsconfig.json ./
COPY drizzle ./drizzle
COPY scripts ./scripts
COPY src ./src

CMD ["npx", "tsx", "scripts/backup-nightly.ts"]
