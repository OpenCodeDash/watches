# 0005 — SQLite store + in-daemon scheduler

Status: accepted

## Context

Watches need durable schedules, current state, check history, and an alert outbox. The service
is single-user and runs as one process; an external cron or job queue would add an operational
dependency for very little gain.

## Decision

- One SQLite database (`watches.db`) under `WATCHES_ROOT` holds `watch`, `check`, `alert`, and
  `spec_version`. Watch state and history are small; one file is easy to back up.
- The daemon runs a scheduler loop that selects due, unpaused watches (`next_check_at <= now`)
  and enqueues them with a small concurrency limit.
- `next_check_at` is persisted, so restarts do not lose the schedule. Overdue watches are
  staggered after a restart instead of all firing at once.
- Per-watch interval (5 minutes to 24 hours, default 30 minutes) with +/-10% jitter.
- Failures use exponential backoff with a cap; a manual check does not reset the schedule
  silently.
- Spec changes (instruction/schema) append a `spec_version`, so a repair has a history.

## Consequences

- No external scheduler to deploy or monitor; the service is self-contained.
- One writer matches the single-process design; concurrent checks are bounded in-process.
- Overdue work after downtime is delayed, not lost, and is spread to avoid a thundering herd.
- A long outage may produce a burst of checks; jitter and backoff bound it.
