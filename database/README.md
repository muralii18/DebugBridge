# DebugBridge Database Setup & Migrations

This directory holds DebugBridge's versioned PostgreSQL SQL migrations and schema documentation.

## Prerequisites

- **PostgreSQL 15+** (tested on PostgreSQL 17; required for column-scoped `ON DELETE SET NULL (<column>)` foreign-key actions).
- Configured environment variables in `backend/.env` (copied from `backend/.env.example`).

## 1. Create the Database

Connect to PostgreSQL as a superuser or database owner (e.g. via `psql` or pgAdmin) and create the `debugbridge` database if it does not already exist:

```sql
CREATE DATABASE debugbridge;
```

## 2. Configure Credentials Safely

Copy `backend/.env.example` to `backend/.env` and set either `DATABASE_URL` or `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, and `PGSSL`:

```env
PGHOST=localhost
PGPORT=5432
PGDATABASE=debugbridge
PGUSER=your_postgres_user
PGPASSWORD=your_postgres_password
PGSSL=false
```

> **Security:** Never commit `backend/.env` or expose database credentials in logs.

## 3. Run Versioned Migrations

From the `backend/` directory:

```bash
# Check pending and applied migrations
npm run db:status

# Apply all pending migrations (verifies PostgreSQL 15+ first)
npm run db:migrate

# Run automated schema, constraint, trigger, and integrity verification
npm run db:verify
```

## 4. Migration Tracking (`schema_migrations`)

Each migration file under `database/migrations/` follows `NNN_description.sql` (for example, `001_initial_schema.sql`).
The backend migration runner executes each pending migration inside a PostgreSQL transaction (`BEGIN` ... `COMMIT`), records its version, name, SHA-256 checksum, and execution duration in `schema_migrations`, and rolls back automatically on failure without marking failed migrations as applied.
