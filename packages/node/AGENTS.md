# Applying @trafficwar/node correctly

Read this guide and the installed package's `README.md` before writing hooks. `@trafficwar/node` is a transport SDK for Node 22+, not automatic instrumentation. This guide assumes Node SDK 5 or newer.

## Decide what to measure

1. Find the application's actual request completion hook, matched route template, and dependency call sites. Start with one measured backend span per selected request. Add only the dependency and edge spans you can measure. Exclude TrafficWar's own ingest/catalog calls and long-lived live streams; use explicit method/template selection for public telemetry.
2. Keep the **operation** (`label`, e.g. `GET /users/:id`), **instance** (`source`, e.g. `backend-a` or `backend-b`), **work** (`operation_type`, e.g. `route.handler`), and **destination** (the server-side API key) separate. Different routes need distinct labels; replicas of the same route should share its label and use different source aliases. Do not add `origin`, `station_name`, `service`, or `service_id` fields. Use `path` for the matched template, not the incoming raw URL.
3. Use `http` / `server` and a plain backend alias for handlers. For outbound HTTP use `external` / `client` and the dependency alias, plus its method and outcome. Use `database`, `redis`, or `s3` for native calls. For HTTP the map checks `source` before `span_kind`: `https://api.example.com` is Edge even with `server`, while `api.example.com` is Backend even with `client`. Use only allowlisted caller origins or bounded aliases such as `web-direct` and `web-other`; do not forward arbitrary `Host`, `Origin`, or `Referer` values.
4. Record wall-clock `timestamp` before each operation and measure `latency_ms` with a monotonic clock. An edge span must cover a separately measured outer boundary, not a copy of the handler and not a browser round trip inferred from server logs or headers. Do not trust a proxy timing header from direct callers. Omit a tier you did not measure.
5. Put related spans next to each other in one capture in dependency → backend → edge order, with one shared `trace_id` and `label`. Keep separate event IDs and actual per-span starts/durations. No `span_id` or `parent_span_id` is supported. An array alone is not a trace.

Treat public telemetry as publication: even redacted route templates, statuses, timings, and dependency names are visible. Use a private destination unless that exposure is explicitly intended. Never include secrets, headers, cookies, request bodies, raw query strings, SQL text, or personal identifiers in event metadata.

## Lifecycle and delivery

- Create one long-lived `TrafficWar` client per service/API key, not per
  request. Load the key from a server-side environment variable. Never send
  it to a browser or commit it.
- `capture(event)` and `capture([events])` validate, snapshot, and enqueue
  synchronously and return `void`. They do not acknowledge durable delivery.
- Automatic batching starts after one second or at 10,000 pending events;
  the default queue bound is 100,000 unacknowledged events. Validation and
  queue overflow can throw; do not let instrumentation replace an
  application's response or hide its original error.
- Supply `onError` to observe background delivery and catalog failures. Await
  `close()` at graceful shutdown or the end of a short-lived job; do not close
  or flush the shared client on every request. Do not exit before shutdown finishes.
- The SDK always spools prepared batches under the running account's home directory. Override `walDir` with a private, persistent path for containers or concurrent senders; give each sender its own directory. The spool does not persist events still in memory or catalog entries.
- Omit `event_id` to use the generated UUIDv7. Do not reuse IDs across
  distinct events. Spans share `trace_id`, not `event_id`.
- Supply `event`, `label`, `source`, `operation_type`, `span_kind`, `timestamp`, and `latency_ms` on every event. Identity strings must be non-blank; latency must be finite and nonnegative. Record the actual start before work and measure duration with a monotonic clock; there is no timestamp default. Do not fill missing measurements with capture time or zero to pass validation.
- HTTP events require `http_method`. HTTP events and `external` events carrying `http_method` require the actual `status_code`, or a non-blank `error`/`error_code` when no response exists. Include the method on outbound HTTP calls; do not omit it to bypass outcome validation.

## Verify the integration

Use a fake ingest endpoint with the real SDK. Drive the real framework hook with a successful request, a failure, and two concrete URLs that match one template. Assert the wire body is a bare array with the real method/status, stable route identity, actual timing, and no sensitive input. For dependency failures without a response, assert a redacted error or stable error code rather than a made-up status. Force capture to fail and verify the original response or exception is unchanged. For multi-span requests, also assert same trace ID and label, distinct event IDs, deepest-first order, and the expected `event` / `source` / `span_kind` for each measured tier. Delivery and catalog registration alone do not prove the map topology.

## Automatic observed pairs

- Accepted captures automatically discover exact event/label pairs. Captured
  values are never rewritten or pinned to a code location. A shared wrapper
  can send different categories and labels on every call, as can batch slots.
- Only an entire call that passes event validation, duplicate-ID checks and queue capacity teaches pairs. Missing, blank, and non-string labels fail validation. Non-blank strings exceeding catalog limits still deliver events but do not register pairs.
- Register only non-blank event/label strings, at most 128 Unicode code points
  each, with no control characters. Preserve case and whitespace exactly;
  identity is the pair, not a concatenation of its values or their cross product.
- One in-memory sent/pending list belongs to each client. New pairs coalesce
  for a fixed 1-second window, not a resetting debounce. Uploads serialize,
  send unsent deltas only and mark sent only after a successful response.
  Repeated captures and concurrent flush calls do not create duplicate uploads.
- Bearer-authenticated `POST /v1/server/catalog` sends only
  `{ captures: [{ event, label, station_known: false }] }`. The backend adds
  and deduplicates rather than replacing the service list. Actual events supply
  station metadata; declarations do not create traffic, clients, latency or lanes.
- No AST/source scanning, explicit declarations, strict/static switches,
  captureEnabled getter, location pinning, filesystem access, JSON persistence,
  API polling, startup registration or wrapper-first-value rewriting exists.
  Do not invent fake captures to register pairs. Python does not register pairs.
- Registration reuses bounded transport retries/timeouts. Failures report
  safely through `onError` and retain pending pairs. Automatic retry cycles
  use exponential cooldowns from 1 s up to 30 s; captures and flush calls cannot
  bypass a cooldown. Without `onError`, a generic error is printed.
- `flush()` awaits current catalog uploads and sends eligible pending pairs,
  bypassing the initial coalescing window but not a failure cooldown. `close()`
  does the same, then stops catalog timers. Catalog failures never reject event
  delivery; counts returned by flush/close are event-only. Failed pending pairs
  can be lost on close or abrupt process exit; there is no durable catalog log.
- Sent pairs remain remembered for the lifetime of that client. Deleting one
  on the server does not clear SDK memory; after SDK restart it can reappear
  when observed again. Independent clients/replicas may upload the same pair;
  the additive server deduplicates them. No complete-list coordination is needed.
- Use stable low-cardinality names: client memory grows with distinct observed
  pairs. Uploads are chunked to 4,000 pairs, but the backend's service capacity
  still applies; permanent errors remain pending on cooldown until close.
- `debug` keeps safe delivery diagnostics. `verbose` logs only successfully
  registered new pairs, not source inventory or every capture. Both default off.

See the README for field details, actor identity, trace examples, and tier precedence.

## Common mistakes and how to fix them

**Dynamic values in identity fields**: Each distinct `source`, `label`, or `operation_type` creates a separate catalog entry and clutters the map. Use stable aliases and route templates, not request parameters or IDs.

```ts
// ✗ WRONG: label varies per request
trafficwar.capture({
  event: "http",
  label: `GET /users/${userId}`,  // Every user ID → new entry
  source: req.headers.host,        // Every hostname → new entry
  // ...
});

// ✓ RIGHT: static values
trafficwar.capture({
  event: "http",
  label: "Get User",        // Same label for all user detail requests
  source: "backend-a",      // Stable instance name
  path: "/users/:id",       // Route template
  // ...
});
```

**Control characters or over-length strings in `event` or `label`**: Strings exceeding 128 Unicode code points or containing control characters are accepted as valid events but skipped for catalog registration. Use short, plain-text names.

```ts
// ✗ WRONG: too long, contains newline
trafficwar.capture({
  event: "user_registration_completion\nstep",  // Control char + too long
  label: "User Registration Complete (Step 1 of 5) - Processing Details",
  // ...
});

// ✓ RIGHT: concise, plain text
trafficwar.capture({
  event: "user",
  label: "Registration",  // Under 128 code points, no controls
  // ...
});
```

**Blank or missing identity strings**: `event`, `label`, `source`, and `operation_type` are required and must be non-blank. All four fail validation if missing, blank, or non-string.

```ts
// ✗ WRONG: blank values
trafficwar.capture({
  event: "",
  label: "   ",
  source: undefined,
  operation_type: "",
  // ...
});  // Throws validation error; nothing captured.

// ✓ RIGHT: all required fields present and non-blank
trafficwar.capture({
  event: "http",
  label: "Homepage",
  source: "backend-a",
  operation_type: "route.handler",
  // ...
});
```

**Forwarding raw headers as `source`**: Use an allowlist. Arbitrary `Host`, `Origin`, or `Referer` values become distinct stations and obscure the real infrastructure.

```ts
// ✗ WRONG: forwards any hostname
trafficwar.capture({
  event: "http",
  source: req.headers["origin"] || "unknown",  // Unbounded cardinality
  // ...
});

// ✓ RIGHT: allow-list with fallback
const allowedOrigins = new Set(["https://app.example.com", "https://staging.example.com"]);
const origin = req.headers.origin && allowedOrigins.has(req.headers.origin)
  ? "web-trusted"
  : "web-other";
trafficwar.capture({
  event: "http",
  source: origin,
  // ...
});
```
