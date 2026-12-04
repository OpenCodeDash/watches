# 0002 — Model reads the page per check, under budgets

Status: accepted

## Context

Sites expose availability and price in wildly different ways: structured data, visible text,
network APIs, and images. A stored selector script is cheap and deterministic but brittle and
site-specific. Letting a model read the rendered page handles arbitrary sites and survives most
layout changes, at the cost of money, latency, and non-determinism on every check.

The user chose model-per-check for v1.

## Decision

Each check renders the page headless, assembles compact evidence (JSON-LD, title, main text,
optional screenshot), and sends it to a schema-constrained model call that returns a small,
fixed state object. Guardrails:

- A cheap `WATCH_MODEL` is used by default and can be set per watch.
- The normalized evidence is hashed over JSON-LD plus the stock/price lines of the visible
  text (not volatile UI chrome); if it is unchanged since the last success, the last state is
  reused and the model call is skipped.
- Per-watch budgets cap checks per day and tokens; input/output tokens and cost are recorded
  per check and shown in the UI.
- Invalid or unparseable output is a failed check, retried once, never silently treated as
  "not in stock".
- Page content is delimited and treated as untrusted; the prompt says to ignore instructions in
  the page.
- The model returns a confidence; low confidence becomes `unknown`.

The model extracts facts only. It never decides whether to notify (ADR 0003).

## Consequences

- Works across arbitrary sites without a stored script per site.
- Every changed page costs a model call; the hash short-circuit and budgets bound the spend.
- Results are less deterministic than a selector recipe. Residual prompt-injection risk is
  accepted for a personal, single-user tool; alerts link to the target so the user can verify.
- A future deterministic recipe can be added per watch as an optimization without changing the
  trigger or notification layers.
