# 0003 — Deterministic edge triggers; the model only extracts

Status: accepted

## Context

"Tell me when it is back in stock" must fire once when availability changes from false to true,
not on every check while it stays true. Prices can flap, pages can be ambiguous, and a model's
opinion is not a stable basis for a notification decision.

## Decision

Triggers are plain, versioned data evaluated by deterministic code over the extracted state:

- Conditions: `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `contains`, `exists`, `changed`,
  `dropped_pct`, over `current`, `previous`, and `baseline` (first successful check).
- Mode `edge`: fire when the conjunction becomes true, re-arm when it becomes false.
- A cooldown prevents flapping from producing a burst of alerts.
- `unknown` is not `false`: it never fires. After N consecutive unknowns (default 3) one
  throttled unknown alert is sent; a success re-arms it.
- The first successful check establishes the baseline and never fires a "changed" trigger.

The model's only job is to produce the state object; the trigger decides whether to notify.

## Consequences

- One alert per real transition; no alert spam while a condition remains true.
- Thresholds, price targets, and status names are auditable and unit-testable without a model.
- A model error can delay an alert (unknown) but cannot fabricate a transition on its own beyond
  the state it returns; the trigger still requires a real condition change.
- Per-watch trigger edits are small data changes, not code changes.
