# @trafficwar/node

Official, dependency-free TrafficWar server SDK for Node.js 22 and newer.

For AI-assisted integration, read [AGENTS.md](AGENTS.md). It ships with the
npm package at `node_modules/@trafficwar/node/AGENTS.md`; link that path from
your application's own agent guidance so the agent knows to read it.

## Install

```sh
npm install @trafficwar/node
# or
pnpm add @trafficwar/node
# or
bun add @trafficwar/node
```

## Capture events

```ts
import { TrafficWar } from "@trafficwar/node";

const trafficwar = new TrafficWar({
  apiKey: process.env.TRAFFICWAR_API_KEY!,
  onError(error) {
    console.error("TrafficWar automatic flush failed", error);
  },
});

// Example measured request start and duration; use your handler's real measurements.
const requestStartedAt = new Date(Date.now() - 184);
trafficwar.capture({
  event: "http",
  http_method: "POST",
  label: "Checkout",
  path: "/v1/checkout",
  source: "backend-a",
  span_kind: "server",
  operation_type: "route.handler",
  status_code: 200,
  timestamp: requestStartedAt,
  latency_ms: 184.2,
  distinct_id: "usr_7f3a91c2",
  properties: {
    device_id: "dev_0198e743-a2c4-7c21",
  },
});
```

`event`, `source`, and `span_kind` together decide which tier this span appears
on. Read [Traces and tiers](#traces-and-tiers) before sending several spans per
request.

`capture` accepts one event or a non-empty array. It validates, snapshots, and
enqueues the input synchronously, then returns `void`; it does not return an
`IngestResult` or wait for the network.

**Accepted captures automatically register observed event/label pairs.** Values
are never rewritten, including calls through shared wrappers. Registration is
memory-only, sends unsent deltas and has no startup inventory, source scanning
or persistence. See [Automatic observed event/label registration](#automatic-observed-eventlabel-registration).

Every event requires `event`, `label`, `source`, `operation_type`, `span_kind`, `timestamp`, and `latency_ms`. The four identity strings must be non-blank; values are preserved, not trimmed or rewritten. Latency must be finite and ≥ 0. Missing fields reject the whole capture call before enqueue or catalog discovery.

`timestamp` is the actual span start, with no capture-time default. `Date` values are serialized as RFC3339 without changing the caller's object; strings must be RFC3339 and numbers must be integer epoch milliseconds.

HTTP events require `http_method`. HTTP events, and `external` events carrying `http_method`, require `status_code` or a non-blank `error`/`error_code` for failures without a response. Send the real response status when available; never fabricate one for a network failure. HTTP category checks ignore case and surrounding whitespace. Related spans must share a non-blank `trace_id`; it remains optional at runtime because a batch can contain independent events.

## Automatic batching

The first queued event starts a one-second timer. The client flushes when that
timer expires or as soon as 10,000 events are pending. TrafficWar's fixed
server batch maximum is 10,000, so a larger queued array is split across
requests.

Every request is a bare JSON array sent to `/v1/server/batch`, including a
single-event capture. The queue holds at most 100,000 unacknowledged events by
default. Configure the timing and queue bound with `flushIntervalMs` and
`maxQueueSize`:

```ts
const trafficwar = new TrafficWar({
  apiKey: process.env.TRAFFICWAR_API_KEY!,
  flushIntervalMs: 1_000,
  maxQueueSize: 100_000,
});
```

If enqueueing would exceed the configured queue limit, `capture` throws a
`TrafficWarValidationError` and enqueues none of that call.

Set `debug: true` to print queue, flush, request, retry, and acknowledgement
diagnostics with `console.debug`. Debug logging is off by default and never
includes API keys or queued event payloads.

```ts
const trafficwar = new TrafficWar({
  apiKey: process.env.TRAFFICWAR_API_KEY!,
  debug: true,
});
```

### Automatic observed event/label registration

```ts
import { TrafficWar, type TrafficWarEvent } from "@trafficwar/node";

const trafficwar = new TrafficWar({
  apiKey: process.env.TRAFFICWAR_API_KEY!,
});

function captureWork(input: TrafficWarEvent) {
  trafficwar.capture(input);
}
// Illustrative timings; supply actual measured span starts and durations.
captureWork({ event: "database", label: "Checkout", source: "db-primary",
  operation_type: "postgres.select", span_kind: "client",
  timestamp: new Date(Date.now() - 12), latency_ms: 12 });
captureWork({ event: "redis", label: "Different label", source: "redis-1",
  operation_type: "redis.get", span_kind: "client",
  timestamp: new Date(Date.now() - 29), latency_ms: 29 });
// Emits database / Checkout and redis / Different label, unchanged.
```

- Accepted captures discover exact pairs; values are never rewritten, including
  shared wrappers and reordered batch slots. Failed validation, duplicate IDs
  and queue rejection never teach any pairs.
- One long-lived client keeps one sent/pending pair list in memory. New pairs
  coalesce for a fixed 1-second window, not a resetting debounce. Uploads are
  serialized; repeats and concurrent flushes cannot duplicate an in-flight POST.
  Uploads contain only unsent deltas, marked sent only after success.
- `POST /v1/server/catalog` uses the same Bearer key and sends only
  `{ captures: [{ event, label, station_known: false }] }`. No station metadata,
  source locations, properties or identifiers are uploaded. Actual events supply
  station metadata. The backend adds/deduplicates instead of replacing the
  service list, so replicas do not need complete-list coordination.
- Registration requires non-blank strings of at most 128 Unicode code points
  without controls. Case and whitespace are preserved exactly. Overly long
  strings and control-containing strings are skipped for catalog purposes but
  do not block otherwise valid events. Missing, blank, or non-string labels
  fail event validation before discovery.
- There is no source scanning, explicit catalog, strict/static switch,
  capture-location pinning, filesystem access, JSON persistence, API polling,
  startup registration or first-value rewriting. Remove obsolete `catalog`,
  `catalogRoot`, `catalogFile`, `strictCatalog`, `staticCatalog` options and use
  neither `TrafficWarCatalogEntry` nor `captureEnabled`; these APIs are removed.
  Do not send fake traffic to register pairs. Python does not register pairs.
- Catalog uploads reuse the client's bounded transport retries and timeout.
  On failure, `onError` is called safely; pending pairs remain in memory and
  automatic retry cycles back off from 1 s up to 30 s. Captures and repeated
  flushes cannot bypass the cooldown. Without `onError`, a generic error prints.
- `flush()` awaits catalog uploads and sends eligible pending deltas, bypassing
  the initial window, but not a failure cooldown. `close()` also awaits work
  and stops catalog timers. Catalog failures do not reject event delivery or
  alter its accepted count. A failed pending registration can be lost on close
  or abrupt exit; there is no durable catalog log or unbounded shutdown retry.
- Sent pairs stay in memory for that client's lifetime. Removing a pair on
  the server does not clear this memory; after SDK restart it can reappear when
  observed again. Independent clients can upload the same pair; the server
  deduplicates it. Use one client per service/key, not one per request.
- Keep identities low-cardinality: memory grows with distinct observed pairs.
  Uploads are chunked at 4,000 entries; the backend service capacity still
  applies. Permanent errors remain pending on cooldown until close.
- `verbose: true` logs successful new-pair registrations only, never a source
  inventory or every capture. When a capture is accepted but its `event` or
  `label` cannot register in the catalog (over 128 Unicode code points, blank,
  or control characters), `verbose` prints a warning naming the field and the
  reason. Debug and verbose remain off by default.

The SDK generates a process-monotonic RFC 9562 UUIDv7 `event_id` for each event
that omits one. A caller may override it with any valid UUID. Caller-owned
objects are never modified.

Canonical `event` categories are `http`, `database`, `redis`, `s3`, and
`external`. Use `external` for an outbound HTTP service that belongs on the
infrastructure tier. Use
`source` for the emitting host or dependency (`backend-a`, `db-primary`,
`redis-1`, `ovh-s3`, `google-routes`, `https://app.example.com`), `label` for
the human route name (`Checkout`), `path` for the route URL
(`/v1/checkout`), and `operation_type` for the concrete work
(`route.handler`, `postgres.select`, `redis.get`, `s3.get_object`,
`google.routes.compute`). For HTTP events, `http_method` is trimmed and
normalized to uppercase and must be a 1–64-character RFC HTTP token. Spans
of one request share `trace_id`. `span_kind` is one of `server`, `client`,
`producer`, `consumer`, or `internal`, lowercase; any other value is
rejected. It does not replace `source`, and it is not decorative: `event`,
`source`, and `span_kind` are the three fields that place a span on a tier.

## Static vs dynamic field values

The four identity fields—`event`, `source`, `label`, and `operation_type`—must
be **static literals** that remain consistent across the same operation. Dynamic
values computed per-request break catalog registration and clutter the event map.

**Identity fields (use static values only):**
- `event`: the category name, e.g. `"http"` or `"database"`. Never computed.
- `source`: a stable alias for the emitting host or dependency, e.g.
  `"backend-a"`, `"db-primary"`, or `"redis-1"`. Use an allowlist if derived
  from headers (e.g. `Origin` → `"web-direct"` or `"web-other"`). Never forward
  raw header values.
- `label`: the human route name, e.g. `"Checkout"` or `"List Users"`. Shared
  across all requests that follow the same code path. Never computed from
  request parameters or IDs.
- `operation_type`: the concrete work name, e.g. `"route.handler"`,
  `"postgres.select"`. Fixed per code location. Never dynamic.

**Example: common mistakes:**
```ts
// ✗ WRONG: dynamic source from Host header
trafficwar.capture({
  event: "http",
  source: req.headers["host"],  // Every hostname becomes a distinct station
  label: req.path,              // Every URL becomes a distinct route
  // ...
});

// ✓ RIGHT: static values
trafficwar.capture({
  event: "http",
  source: "backend-a",           // Stable instance alias
  label: "List Users",           // Same label for GET /users, /users?page=2, etc
  path: req.route || req.path,   // The route template, e.g. "/users"
  // ...
});

// ✗ WRONG: dynamic label
const label = `${req.method} ${req.path}`;  // Varies per request
trafficwar.capture({ event, source, label, /* ... */ });

// ✓ RIGHT: static label
trafficwar.capture({
  event: "http",
  label: "List Users",  // Same for all /users requests
  path: "/users",       // The matched route template
  http_method: "GET",
  // ...
});
```

Overly long `event` or `label` strings (over 128 Unicode code points) are
accepted as valid events but do not register in the automatic event catalog.
Whitespace and case are preserved exactly; treat the pair as the identity, not
a concatenation of its parts.

## Traces and tiers

Spans of one request share `trace_id` and `label`. There is no `span_id` or
`parent_span_id` on the wire, so TrafficWar places each span on a tier from its
own fields, in this order:

1. `event` is `database`, `redis`, `s3`, or `external` —
   **infrastructure**.
2. `event` is `http` and `source` is an absolute `http(s)://` URL, or starts
   with `web`, `browser`, `client`, `edge`, or `frontend` followed by a
   separator or nothing (`web`, `web-eu`, `frontend.eu`, but not `webhooks`)
   — **edge**.
3. `event` is `http` and `source` contains `api`, `backend`, or `server` as a
   token delimited by `-`, `_`, or `.` — **backend**.
4. `event` is `http` and `span_kind` is `server` — **backend**; `client` —
   **edge**.
5. Anything else — **edge**.

For HTTP, `source` is compared case-insensitively before `span_kind`. `https://api.example.com` matches Edge even with `server`; `api.example.com` matches Backend even with `client`. Use a plain alias such as `backend-a` for the handler and a known origin or `web-direct` for the edge. If no source rule matches, only `server` and `client` affect the tier; the other kinds fall through to Edge. `operation_type` names the work, not the tier.

In the application map, Edge and Backend stations are grouped by `label`; `source` distinguishes instances of that operation. For example, `GET /users/:id` from `backend-a` and `backend-b` is one Backend station with two instances, not two routes. Infrastructure grouping depends on the category: for example, `redis-1` and `redis-2` can share a Redis station, whereas `external` services group by source. The TrafficWar homepage demo has its own route display rules; do not copy its captions into SDK fields. The API key selects the destination service independently of all station names.

### Send a complete trace

Send related spans contiguously in dependency → backend → edge order, omitting unmeasured tiers. Record each actual start so the waterfall can reconstruct the timing. Keep child intervals within the measured parent interval; overlapping calls can sum to more than their parent, so don't adjust real durations to make the totals fit.

This fixture shows field values and ordering. In an integration, replace every sample offset, duration, and status with the actual observation.

```ts
const trace_id = crypto.randomUUID();
const startedAt = Date.now();
const at = (offsetMs: number) => new Date(startedAt + offsetMs);
const label = "Checkout";
const path = "/v1/checkout";
const distinct_id = "usr_7f3a91c2";

trafficwar.capture([
  { event: "database", label, path, distinct_id, trace_id,
    source: "db-primary", operation_type: "postgres.select",
    span_kind: "client", timestamp: at(20), latency_ms: 48.2 },
  { event: "redis", label, path, distinct_id, trace_id,
    source: "redis-1", operation_type: "redis.get",
    span_kind: "client", timestamp: at(70), latency_ms: 1.4 },
  { event: "s3", label, path, distinct_id, trace_id,
    source: "receipts.ovh-s3", operation_type: "s3.put_object",
    span_kind: "client", timestamp: at(75), latency_ms: 22.0 },
  { event: "external", label, path, distinct_id, trace_id,
    source: "payment-gateway", operation_type: "payment.authorize",
    span_kind: "client", timestamp: at(100), latency_ms: 20.0,
    http_method: "POST", status_code: 200 },
  { event: "http", label, path, distinct_id, trace_id,
    source: "backend-a", operation_type: "route.handler",
    span_kind: "server", timestamp: at(8), latency_ms: 160,
    http_method: "POST", status_code: 200 },
  { event: "http", label, path, distinct_id, trace_id,
    source: "https://app.example.com", operation_type: "http.request",
    span_kind: "client", timestamp: at(0), latency_ms: 184.2,
    http_method: "POST", status_code: 200 },
]);
```

That trace renders as one journey: an edge station for `Checkout` with
`https://app.example.com` as its caller, a backend station for `Checkout`
served by `backend-a`, and four infrastructure stations beneath it.

A single-span request can send one complete `http` server event with all required fields; it does not need synthetic dependency or edge spans.

### Edge spans emitted by a server

A server cannot measure a browser's round trip. If you emit the edge span from
your backend, make it the widest interval you actually measured — the full
server-side hop including routing and middleware — and let the server span
cover only the handler. Do not invent a client round trip, and do not drop
`latency_ms` to sidestep the problem: missing latency is rejected. If you have nothing wider than the handler to
report, send the server span alone. A trace does not require an edge span.
If an outer proxy supplies timing, use only values overwritten by that trusted proxy and received through the expected path. Label the result as a server-side measurement, not browser or CDN latency.

### Two cautions

`source` is part of the metric aggregation grain. When you derive it from
`Origin` or `Referer`, those are caller-controlled values: match them against
an allowlist of hostnames you expect and collapse the rest to a single value
such as `web-other`, rather than forwarding arbitrary header content.

For an outbound third-party HTTP call, send `event: "external"` with
`span_kind: "client"`. Keep the provider in `source` and the API action in
`operation_type`:

```ts
trafficwar.capture({
  event: "external",
  source: "google-routes",
  label: "Route planner",
  span_kind: "client",
  operation_type: "google.routes.compute",
  timestamp: new Date(Date.now() - 13),
  http_method: "POST",
  status_code: 200,
  latency_ms: 13,
});
```

This creates a source-keyed infrastructure station. The incoming caller remains
an `http` client span. If a request has no trusted `Origin` or `Referer`, use a
stable value such as `web-direct`; never substitute your own API `Host` header.

## Actor identity and application errors

Use a stable pseudonymous `distinct_id` derived by your backend so one actor
keeps the same identity across devices. Prefer an opaque internal ID or a
backend-only HMAC; do not send a raw email address. Keep a separate
installation identifier such as `device_id` in `properties` when device-level
investigation matters.

Capture the actual HTTP status once the framework selects it. If no response exists, omit `status_code` and send a stable `error_code` such as `UPSTREAM_TIMEOUT` or a redacted nonblank `error`. A status of 400 or higher, `error`, or `error_code` marks failure. The server accepts `exception` as a legacy fallback for an omitted `error`, but it does not satisfy SDK HTTP outcome validation. Only include redacted diagnostics in `properties`; they do not classify failures. Handle capture failures separately so they cannot replace the response or mask the original exception.

For S3, a provider alias such as `ovh-s3`, `aws-s3`, or `minio` creates one
provider station. Prefix it as `<bucket>.<provider>` only when the map should
separate buckets: `assets.ovh-s3` and `archive.ovh-s3` become distinct
stations, while `operation_type` values such as `s3.get_object` and
`s3.put_object` remain operation dots. The final dot is the reserved
bucket/provider separator, so provider aliases must not contain dots.

The package exports `EventCategory`, `OperationType`, `KnownS3Provider`, and
`S3Source` for typed wrappers. These types suggest the canonical values in
editors while still accepting custom event, operation, and provider aliases:

```ts
import type { S3Source } from "@trafficwar/node";

const assets: S3Source = "assets.ovh-s3";
```

## Shutdown

Always await `close` during graceful application shutdown:

```ts
const result = await trafficwar.close();
console.log(result.accepted, result.batches.length);
```

`close` stops automatic work and sends every queued event. It returns an
aggregate `FlushResult`: `accepted` is the number of events drained, and
`batches` contains one `IngestResult` per HTTP request. The automatic timer is
unref'ed and will not keep Node running, so exiting without awaiting `close`
can lose pending events.

`captureBatch(events)` remains as a deprecated compatibility alias. New code
passes the non-empty array directly to `capture(events)`.

## Delivery, retries, and errors

The SDK prepares each HTTP batch once. Its compact JSON bytes, optional gzip
bytes, generated event IDs, and internal idempotency key stay stable across
bounded retries. Idempotency is an internal delivery detail rather than part of
the `capture` API.

Transport failures, per-attempt timeouts, and HTTP 408, 425, 500, 502, 503,
504, 521, and 522 use exponential full jitter. `Retry-After` is honored as a minimum delay
up to 60 seconds; larger values are surfaced immediately as API errors. HTTP
409 and 429 are never retried.

An automatic delivery failure invokes optional `onError`. The handler is
observational: the failed prepared batch remains queued. A later automatic
attempt or `close` retries that same batch, and `close` surfaces an error if
delivery still fails.

The client always writes each prepared batch as `<id>.json.gz` before sending.
The default is `~/.trafficwar/wal/node/<scope>/`, where the scope is a hash of
the working directory, ingest URL, and API key. Set `walDir` to override it.
Use a writable, private directory on persistent storage, with a separate path
for each concurrent sender. The compression option controls only HTTP encoding,
not the gzip files on disk. On startup the client
sends saved batches before new ones, reusing the filename as the idempotency
key and deleting the file only after a valid acknowledgement. Events still
in memory can be lost on exit, and the existing queue limit still applies.
Monitor disk space; old unacknowledged files are not evicted. Server
deduplication is limited to the lifetime of its idempotency receipt.

## Client options

- `apiKey` (required): TrafficWar server API key.
- `baseUrl`: ingest origin. Defaults to `https://ingest.trafficwar.tech`.
- `debug`: print safe batch lifecycle diagnostics with `console.debug`.
  Defaults to `false`.
- `verbose`: log successfully registered new pairs. Defaults to `false`.
- `timeoutMs`: timeout for each attempt. Defaults to 30,000 ms, safely above
  TrafficWar's 10-second durable acknowledgement window.
- `maxRetries`: retries after the first attempt. Defaults to 3.
- `walDir`: override the always-on replay directory.
- `compression`: `"auto"`, `"gzip"`, or `"none"`. Defaults to `"auto"`.
- `compressionThresholdBytes`: gzip threshold in auto mode. Defaults to 1024.
- `flushIntervalMs`: delay from the first pending event to automatic flush.
  Defaults to 1,000 ms.
- `maxQueueSize`: maximum unacknowledged events. Defaults to 100,000.
- `onError`: optional callback for automatic delivery and catalog errors.
- `fetch`: injected Fetch-compatible function, primarily for testing.

The SDK sends `Content-Type: application/json`, `Authorization: Bearer ...`, a
server SDK User-Agent, and `x-trafficwar-sdk`. It never sends `Origin`.

Decoded JSON is limited to 8 MiB. The identity or gzip wire body is limited to
2 MiB. Auto mode gzip-compresses bodies at or above the configured threshold.

```ts
import {
  TrafficWarApiError,
  TrafficWarConnectionError,
  TrafficWarProtocolError,
  TrafficWarRateLimitError,
  TrafficWarValidationError,
} from "@trafficwar/node";

trafficwar.capture({ event: "http", label: "Checkout", source: "backend-a",
  span_kind: "server", operation_type: "route.handler", http_method: "POST",
  timestamp: new Date(Date.now() - 184), latency_ms: 184, status_code: 500 });

try {
  await trafficwar.close();
} catch (error) {
  if (error instanceof TrafficWarRateLimitError) {
    console.error(error.period, error.remainingEvents, error.retryAfterSeconds);
  } else if (error instanceof TrafficWarApiError) {
    console.error(error.status, error.ingestId, error.details);
  } else if (error instanceof TrafficWarConnectionError) {
    console.error(error.timedOut, error.attempts, error.idempotencyKey);
  } else if (
    error instanceof TrafficWarProtocolError ||
    error instanceof TrafficWarValidationError
  ) {
    console.error(error.message);
  }
}
```

Delivery errors retain the batch's internal idempotency key. HTTP and protocol
errors also retain the status, parsed response details, `Retry-After` as
`retryAfterSeconds`, and the ingest ID when supplied by TrafficWar. Rate-limit
errors additionally map `period`, `used`, `limit`, `remainingEvents`,
`batchEvents`, and `retryAfterSecs`.

CommonJS is also supported:

```js
const { TrafficWar } = require("@trafficwar/node");
```

## License

MIT
