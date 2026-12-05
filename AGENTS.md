# TrafficWar SDKs — agent guidance

This repository contains transport SDKs, not automatic framework or database
instrumentation. Framework integration examples live under `examples/`.

## Integrating an application

- For Node.js, read `packages/node/AGENTS.md` and `packages/node/README.md`.
  The Node guide is also included in the npm package at
  `node_modules/@trafficwar/node/AGENTS.md`. Agents do not necessarily load
  guidance from dependencies automatically; link it from the application's
  own `AGENTS.md` when integrating the SDK.
- For Python, start with [AI-assisted integration](packages/python/README.md#ai-assisted-integration)
  and check the actual installed version's API. Automatic batching and required complete event inputs need
  Python SDK 2.0.0 or newer; do not assume an older installation exposes them.
- Keep `event` and `label` stable across requests. Use the canonical taxonomy
  and trace rules in the package README. Never put request IDs or user data
  into labels or dependency aliases.
- Both SDKs require `event`, `label`, `source`, `operation_type`, `span_kind`, `timestamp`, and `latency_ms`. Supply non-blank identity strings, actual span starts, and finite nonnegative measured durations; do not synthesize measurements to pass validation. HTTP events require a method; HTTP and external-with-method events require a response status or a non-blank error/error_code for failures without a response. Related spans share one non-blank trace ID; standalone events may omit it.
- Node automatically registers exact observed event/label pairs only after
  successful capture validation and queue acceptance. Values are never pinned
  to a code location or rewritten. Use one long-lived client per service/key.
  Do not create fake captures or declarations; there is no startup inventory.
- Catalog memory is per client and not persistent. No scanning, filesystem,
  JSON, API polling, explicit catalog, or strict/static options are supported.
  Python does not yet register observed pairs.

## Field semantics

Understanding these field roles prevents the most common integration mistakes:

| Field | Role | Correct values | Wrong values |
|---|---|---|---|
| `event` | Event category | `"http"`, `"database"`, `"redis"`, `"s3"`, `"external"` | Computed strings, free text |
| `source` | Stable instance alias for the emitting host or dependency | `"backend-a"`, `"db-primary"`, `"redis-1"`, `"google-routes"` | `request.headers.host`, raw URLs from untrusted headers |
| `label` | Human-readable route name, shared by all spans of that operation | `"Checkout"`, `"GET /users/:id"` | `f"GET {request.path}"`, `"User profile page v2 for existing users"` |
| `operation_type` | The concrete work performed | `"route.handler"`, `"postgres.select"`, `"redis.get"` | `"user_query"`, `"my_function"` |
| `span_kind` | Actor role; determines tier with `event` and `source` | `"server"`, `"client"` | Omitted, used as tier override for `source` |
| `path` | Matched route template, not the raw URL | `"/users/:id"` | `request.url`, `"/users/123"` |

**Identity fields must be static literals:**
- `source`, `label`, and `operation_type` must remain constant for the same operation across all requests.
- Dynamic values (computed per-request from IDs, paths, or headers) create unbounded cardinality: each unique value becomes a distinct station or route in the map.
- Identity strings over 128 Unicode code points or containing control characters are accepted as events but skipped for catalog registration (Node SDK only).

**Tier placement depends on three fields:**
- `event`, `source`, and `span_kind` together determine which tier a span appears on.
- `source` is checked before `span_kind` for HTTP events: `https://api.example.com` is Edge even with `span_kind="server"`.
- Use `source="backend-a"` (plain alias) for handler spans, `source="https://app.example.com"` or `source="web-direct"` for edge spans.

## Maintaining the SDKs

- Keep Node dependency-free, server-only, and compatible with Node 22+;
  examples require Node 22.13+. Python supports 3.9+.
- Preserve the event wire contract, synchronous Node enqueue behavior,
  immutable snapshots, queue bounds, and retry/idempotency behavior.
- Keep one in-memory sent/pending pair list per client. Coalesce discoveries
  for a fixed 1-second window, serialize uploads, send unsent deltas only, and
  mark sent only on success. POST event,label,station_known:false only to the
  additive backend; actual events supply station metadata. Catalog failures
  use onError safely, retain pending identities and retry on bounded cooldowns,
  not per capture. flush/close await work without failing event delivery.
- Never rewrite event/label values, restore scanning/persistence, log payloads
  or credentials, or make catalog-valid labels a requirement for valid events.
  Keep debug diagnostics; verbose logs successful new registrations only. When
  verbose is on, also log which captures were skipped for catalog registration
  and why (too long, control chars, etc.).
- Server deletion does not clear a running client's sent memory; restart and
  observe the pair again to register it anew. Keep labels low-cardinality.
- Update the package README, agent guide, tests, and `CHANGELOG.md` when a
  public contract changes. Keep agent guidance included in npm packaging.
- Verify Node changes with `npm run check`, `npm test`, `npm run build`, and
  `npm run smoke`. For integration changes, also run
  `npm run check:examples:node` and `npm run test:examples:node`.
- Python checks and build commands are in `CONTRIBUTING.md`.
- Do not publish, push, or bump release versions unless requested. Never
  commit API keys, registry tokens, or customer event payloads.
