# 0004 — Gotify + an alert outbox

Status: accepted

## Context

A trigger is only useful if the alert reaches the user. Notification delivery can fail (Gotify
down, network error, token rotated), and an alert that is lost because delivery failed is worse
than a delayed one.

## Decision

Use a `Notifier` interface with a `GotifyNotifier` implementation:

- `POST {GOTIFY_URL}/message` with `title`, `message`, `priority`, and a click-through URL in
  `extras`.
- One shared Gotify app token for v1; per-watch priority.
- Every alert is written to an `alert` outbox row **before** delivery, then delivered with
  bounded retries and exponential backoff.
- Delivery status is persisted (`pending` / `delivered` / `failed`) and shown in the UI, so a
  delivery failure is visible and retryable.
- Unknown/degraded notifications are throttled and re-armed on success.
- Tokens are read from the environment, never stored in the database, and redacted from logs.

## Consequences

- A Gotify outage delays alerts instead of losing them.
- The outbox adds one table and a small retry worker, and makes delivery observable.
- Additional channels (webhook, ntfy, email) can implement the same interface later.
- One shared token is simpler but means every watch writes to the same Gotify app; per-watch
  tokens are a later option.
