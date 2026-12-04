# 0001 — Standalone service, no harness dependency

Status: accepted

## Context

The research harness already owns a browser, SQLite, a daemon, and an SSE event stream. A
recurring watch is a different workstream: it checks one target on a schedule and alerts on a
state transition, rather than discovering and ranking listings once. Coupling the two would tie
two deployments together and make the research service responsible for scheduling and
notification concerns it does not need.

The harness is an application, not a library: it has no exports map and no stable package
surface. Importing from it would make every watches deploy depend on a harness checkout.

## Decision

Build `watches` as a standalone TypeScript service in its own repository. Copy the small,
self-contained primitives it needs from the harness, with origin attribution in each file:

- `src/browser/mcp.ts` from `harness/src/browser/mcp.ts`
- `src/model/responses.ts` from `harness/src/vision/responses.ts`
- `src/util/net.ts` from `harness/src/util/net.ts` (SSRF guard)

The service exposes an authenticated HTTP API. Backdash proxies it, dash renders it, and the
opencode plugin calls it, so the product surface stays unified while the runtime stays
independent.

## Consequences

- The watches service can be deployed, restarted, and versioned without touching harness.
- About 300 lines are duplicated. If a third consumer appears, extract a shared package; until
  then, copying is cheaper than a release/pinning process.
- Cross-service integration (backdash, dash, plugin) is explicit and testable at the HTTP
  boundary.
- The copied files must be kept in sync manually; the header comment says where they came from.
