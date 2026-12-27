#!/bin/sh
# Aplica o SQL duas vezes (tem que ser idempotente) num banco descartável e roda os checks.
# Usa PGHOST/PGUSER/PGPASSWORD do ambiente; o padrão é o Postgres local.
set -e
cd "$(dirname "$0")"
export PGHOST="${PGHOST:-localhost}" PGUSER="${PGUSER:-postgres}" PGCLIENTENCODING=UTF8 PGOPTIONS='-c client_min_messages=warning'
PSQL="$(command -v psql || echo '/c/Program Files/PostgreSQL/16/bin/psql.exe')"
B=quartinho_teste
"$PSQL" -qd postgres -c "drop database if exists $B" -c "create database $B"
trap '"$PSQL" -qd postgres -c "drop database if exists $B"' EXIT
# o mínimo do Supabase que o SQL pressupõe
"$PSQL" -qd $B -v ON_ERROR_STOP=1 <<'SQL'
do $$ begin create role anon;          exception when duplicate_object then null; end $$;
do $$ begin create role authenticated; exception when duplicate_object then null; end $$;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as 'select null::jsonb';
SQL
"$PSQL" -qd $B -v ON_ERROR_STOP=1 -1 -f schema.sql -f api-ia.sql
"$PSQL" -qd $B -v ON_ERROR_STOP=1 -1 -f schema.sql -f api-ia.sql
"$PSQL" -qd $B -f checks.sql
