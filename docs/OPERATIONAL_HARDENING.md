# Runtime Operational Hardening

## Summary

This work addresses the operational-hardening findings around diagnostics,
periodic workers, shared service instances, and memory pressure. It also
verified the existing authentication retry and production migration workflows.

## Error diagnostics and pollers

- Structured errors retain diagnostic fields such as `code`, `syscall`,
  `address`, and `port`, in addition to the message and stack. Sensitive-field
  redaction remains in place.
- Database log-sink failures are reported explicitly instead of being silently
  discarded.
- The transaction monitor, recurring-payment worker, and contribution indexer
  identify themselves in logs, guard against overlapping ticks, and report
  deadline overruns. Default deadlines are 120 seconds, 600 seconds, and 900
  seconds respectively; each can be overridden with
  `TRANSACTION_MONITOR_TICK_TIMEOUT_MS`,
  `RECURRING_PAYMENT_TICK_TIMEOUT_MS`, or
  `CONTRIBUTION_INDEXER_TICK_TIMEOUT_MS`.
- A deadline overrun is diagnostic, not cancellation: the in-flight operation
  continues, and its overlap guard stays active until it settles. This avoids
  starting duplicate work while the original tick is still running.
- Contribution-transfer fetch errors propagate to the indexer rather than
  marking an incomplete block range as successfully indexed.

## Authentication and audit-noise review

No additional auth/persona logging changes were justified by the code review:
unauthenticated requests are treated as signed out, auth queries do not poll or
retry by default, refresh is single-flight with bounded retry/backoff, and the
legacy operational audit middleware is not mounted. These controls already
limit repeated failed-refresh and unauthenticated audit noise.

## Shared service instances and operational metadata

- Redis, CCXT, and shared gateway-adapter creation use a common singleton
  registry. Price-history fallback now uses the existing CCXT service rather
  than constructing a separate exchange client.
- Gateway Agent and Gateway Service remain separate abstractions; their
  underlying shared adapters are reused.
- Operational metadata uses deterministic service IDs, inventories configured
  expected services, checks database and Redis health, and reports singleton
  counts and duplicate-instance findings.
- Database and Redis endpoint metadata contains only host and port, not URL
  credentials.

## Memory monitoring and heap snapshots

Memory-pressure indicators use heap usage as a percentage of the V8 heap limit:
warning pressure begins above 70%, and critical pressure begins above 85%.
These indicators describe V8 heap usage, not total process RSS or container
memory; Node's heap limit should still be configured consistently with the
container limit.

Heap snapshots are disabled unless `HEAP_SNAPSHOT_ENABLED=true`. When enabled,
the default trigger is 85% of the V8 heap limit, with a one-hour cooldown and a
maximum of two retained snapshots. These settings can be overridden with
`HEAP_SNAPSHOT_THRESHOLD_PERCENT`, `HEAP_SNAPSHOT_COOLDOWN_MS`,
`HEAP_SNAPSHOT_MAX_FILES`, and `HEAP_SNAPSHOT_DIR`. By default, snapshots are
written under `server/logs/heap-snapshots`.

Heap snapshots contain sensitive live-process data and can pause the event
loop. Protect any custom output directory accordingly. POSIX directory
permissions are restricted where supported; Windows ACLs are not changed by
the monitor.

## Production migrations

No migration-startup code change was needed. Production application startup
already rejects `RUN_MIGRATIONS=true`; the documented deployment workflow in
[DATABASE_DEPLOYMENT.md](./DATABASE_DEPLOYMENT.md) applies migrations once
before rolling out the application. The runner takes a PostgreSQL advisory lock
and exits non-zero on reported failure. Deployments must stop if it fails.

The workflow's current limitations remain relevant: the TypeScript migration
runner executes its registered sequence but does not maintain per-migration
applied-version history. Review repeat-safety against the actual database,
back up production, and validate on staging before rollout.

## Validation

- `npm exec -- vitest run server/__tests__/logger.test.ts
  server/__tests__/heapSnapshotMonitor.test.ts
  server/__tests__/operationalMetadata.test.ts` — passed, 12 tests across 3
  files.
- `npm run build:backend` — passed. The build emitted an existing warning about
  an unused `v1` import from `uuid` in the generated server bundle.
- `git diff --check` — passed. Git also reported a line-ending conversion
  notice for the existing edit in `client/src/contexts/auth-context.tsx`.
- `npm run typecheck:root` — did not complete after 10 minutes without output
  and was stopped; no typecheck result is available.
