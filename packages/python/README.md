# TrafficWar Python SDK

Official, typed Python server SDK for durable event ingestion into
[TrafficWar](https://trafficwar.tech).

> **Breaking changes in 2.0.0:** capture uses automatic batching and requires
> complete event inputs. See [Event fields](#event-fields) and the lifecycle
> examples below before upgrading.

## AI-assisted integration

1. Use `trafficwar` 2.0+ in a trusted backend. Installing it does not instrument your framework. Find the request completion hook and matched route template. Reuse one sync or async client per server-side API key; drain it during graceful shutdown, not per request.
2. Start with one measured handler span: `event="http"`, `span_kind="server"`, `source="backend-a"`, `operation_type="route.handler"`. Use a stable `label` such as `GET /users/:id` and the matched `path` such as `/users/:id`. Different routes need distinct labels; replicas share the label and differ by `source`. The API key selects the service; do not invent `origin`, `station_name`, or `service_id` fields. Keep identity fields static: use stable aliases for `source`, not request headers. Use route templates for `label`, not computed values per request.
3. Record the wall-clock start before work and elapsed time with `perf_counter()`. Add only measured dependency and edge spans. An outer server-side interval is not a browser round trip. Use the rules in [Traces and tiers](#traces-and-tiers) before choosing the source. Exclude TrafficWar's own requests and live streams from instrumentation.
4. Record the actual method and response status, or a nonblank error/code if no response exists. Keep capture failures from changing the response or hiding an application exception. Do not capture raw URLs, headers, cookies, bodies, SQL, secrets, or personal data. Use a private destination unless publishing route, outcome, and timing metadata is intentional.
5. Verify through the real framework hook with fake ingest: exercise success, failure, and two URLs matching the same template. Check stable route identity, actual outcome and timing, redaction, and that a failed capture leaves the application outcome intact. For a trace, check the same `trace_id` and `label`, unique event IDs, and dependency → backend → edge wire order. **Python does not register a catalog of observed pairs; use Node SDK for services requiring catalog visibility.**

## Install

```bash
pip install trafficwar
```

Python 3.9 or newer and HTTPX `>=0.28.1,<1` are supported.

## Synchronous client

The fixed durations and timestamp offsets in the examples below are illustrative.
In an integration, record each operation's actual start timestamp and measure its
elapsed duration with a monotonic clock; do not use capture time as the start of
an operation that has already finished or copy the sample durations.

```python
from datetime import datetime, timezone

from trafficwar import Event, TrafficWar

trafficwar = TrafficWar("tw_live_...")
try:
    event: Event = {
        "event": "http",
        "timestamp": datetime.now(timezone.utc),
        "http_method": "POST",
        "label": "Checkout",
        "path": "/v1/checkout",
        "source": "backend-a",
        "span_kind": "server",
        "operation_type": "route.handler",
        "status_code": 200,
        "latency_ms": 184.2,
        "distinct_id": "usr_7f3a91c2",
        "properties": {
            "device_id": "dev_0198e743-a2c4-7c21",
        },
    }
    trafficwar.capture(event)
finally:
    flushed = trafficwar.close()

print(flushed.accepted, len(flushed.batches))
```

Synchronous `capture` accepts one mapping or a non-empty iterable of mappings.
It validates, snapshots, and enqueues the input, then returns `None` without
waiting for the network. Reuse one thread-safe client across calls. It is also
a context manager; leaving the context calls `close()`.

## Asynchronous client

The array form may send related spans or independent events. For a trace, emit
dependency spans first and the edge span last, and set `timestamp` on every span; see
[Traces and tiers](#traces-and-tiers).

```python
import uuid
from datetime import datetime, timedelta, timezone

from trafficwar import AsyncTrafficWar

trafficwar = AsyncTrafficWar("tw_live_...")
started_at = datetime.now(timezone.utc)
trace_id = str(uuid.uuid4())


def at(offset_ms: float) -> datetime:
    return started_at + timedelta(milliseconds=offset_ms)


common = {
    "label": "Pricing",
    "path": "/pricing",
    "distinct_id": "usr_7f3a91c2",
    "trace_id": trace_id,
}

try:
    await trafficwar.capture(
        [
            {
                **common,
                "event": "database",
                "source": "db-replica-1",
                "operation_type": "postgres.select",
                "span_kind": "client",
                "timestamp": at(12),
                "latency_ms": 6.1,
            },
            {
                **common,
                "event": "redis",
                "source": "redis-1",
                "operation_type": "redis.get",
                "span_kind": "client",
                "timestamp": at(20),
                "latency_ms": 1.4,
            },
            {
                **common,
                "event": "s3",
                "source": "assets.ovh-s3",
                "operation_type": "s3.get_object",
                "span_kind": "client",
                "timestamp": at(25),
                "latency_ms": 22.0,
            },
            {
                **common,
                "event": "external",
                "source": "search-provider",
                "operation_type": "search.query",
                "span_kind": "client",
                "http_method": "POST",
                "status_code": 200,
                "timestamp": at(48),
                "latency_ms": 12.0,
            },
            {
                **common,
                "event": "http",
                "http_method": "GET",
                "status_code": 200,
                "source": "backend-a",
                "operation_type": "route.handler",
                "span_kind": "server",
                "timestamp": at(5),
                "latency_ms": 68.0,
            },
            {
                **common,
                "event": "http",
                "http_method": "GET",
                "status_code": 200,
                "source": "https://app.example.com",
                "operation_type": "http.request",
                "span_kind": "client",
                "timestamp": at(0),
                "latency_ms": 82.4,
            },
        ]
    )
finally:
    flushed = await trafficwar.aclose()

print(flushed.accepted, len(flushed.batches))
```

Async `await capture(...)` accepts the same single-event or non-empty iterable
input and waits only for validation and enqueueing. It does not wait for an
HTTP request or return an `IngestResult`. `AsyncTrafficWar` can also be used as
an async context manager.

## Automatic batching

The first queued event starts a one-second timer. A client flushes when that
timer expires or as soon as 10,000 events are pending. TrafficWar's fixed
server batch maximum is 10,000, so a larger queued iterable is split across
requests.

Every request is a bare JSON array sent to `/v1/server/batch`, including a
single-event capture. The queue holds at most 100,000 unacknowledged events by
default. Configure the timing and bound with `flush_interval` and
`max_queue_size`:

```python
client = TrafficWar(
    "tw_live_...",
    flush_interval=1.0,
    max_queue_size=100_000,
)
```

If enqueueing would exceed the configured queue limit, `capture` raises
`ValidationError` and enqueues none of that call. Iterables are eagerly
consumed so callers can safely reuse or mutate their original objects after
`capture` returns.

## Event fields

`Event` is a `TypedDict` requiring all seven fields: `event`, `label`,
`source`, `operation_type`, `span_kind`, `timestamp`, and `latency_ms`.
The four identity strings must be nonblank. `span_kind` must be `server`,
`client`, `producer`, `consumer`, or `internal`. `latency_ms` must be finite
and non-negative (zero is valid). `timestamp` must be an explicit RFC3339
string, epoch milliseconds, or timezone-aware `datetime`; datetimes normalize
to UTC RFC3339. The SDK never supplies capture time for a missing timestamp.

Additional optional fields:

- `event_id`
- `properties` (JSON)
- `user_agent`, `ip`, `country`, `city`
- `trace_id`, `distinct_id`, `path`
- `http_method` (trimmed and normalized to uppercase; must be a
  1–64-character RFC HTTP token)
- `error`, `exception`, `error_code`
- `status_code` (0–65535)

`event="http"` requires `http_method`. HTTP events and `external` events
with `http_method` require either a valid `status_code` or a nonblank `error`
or `error_code` for a network failure with no response. `exception` alone is
not an outcome. Category checks ignore case and surrounding whitespace but
do not rewrite `event`. Supplied status codes retain the 0–65535 range.

`trace_id` is optional at runtime: a batch alone does not imply a trace.
Related spans must share a nonblank real trace ID. Independent events may
omit it; the SDK never generates fake correlation IDs.

The SDK generates a process-monotonic RFC 9562 UUIDv7 `event_id` for each event
that omits one. A caller may override it with any valid UUID.

Canonical `event` categories are `http`, `database`, `redis`, `s3`, and
`external`. Use `external` for an outbound HTTP service that belongs on the
infrastructure tier. Use `source` for the emitting host or dependency
(`backend-a`, `db-primary`, `redis-1`, `ovh-s3`, `google-routes`), `label` for
the human route name (`Checkout`), `path` for the route URL
(`/v1/checkout`), and `operation_type` for the concrete work
(`route.handler`, `postgres.select`, `redis.get`, `s3.get_object`,
`google.routes.compute`). Spans of one request share `trace_id`. `span_kind`
does not replace `source`, and it is not decorative: `event`, `source`, and
`span_kind` are the three fields that place a span on a tier.

## Static vs dynamic field values

The four identity fields—`event`, `source`, `label`, and `operation_type`—must
be **static literals** that remain consistent across the same operation. Dynamic
values computed per-request break catalog registration in the Node SDK and
clutter the event map in both SDKs.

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
```python
# ✗ WRONG: dynamic source and label from request data
client.capture(
    {
        "event": "http",
        "source": request.headers.get("host", ""),  # Every hostname → distinct station
        "label": f"GET {request.path}",  # Every URL → distinct route
        "path": request.path,
        # ...
    }
)

# ✓ RIGHT: static values
client.capture(
    {
        "event": "http",
        "source": "backend-a",  # Stable instance alias
        "label": "List Users",  # Same label for GET /users, /users?page=2, etc.
        "path": "/users",  # The matched route template
        "http_method": "GET",
        # ...
    }
)
```

Overly long `event` or `label` strings (over 128 Unicode code points) are
accepted as valid events but do not register in the automatic event catalog
(Node SDK only; Python does not register a catalog). Whitespace and case are
preserved exactly; treat the pair as the identity, not a concatenation of its
parts.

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

For HTTP, `source` is compared case-insensitively before `span_kind`: `https://api.example.com` is Edge even with `server`, while `api.example.com` is Backend even with `client`. If no source rule matches, only `server` and `client` affect the tier. `operation_type` names the work, not the tier.

In the application map, Edge and Backend stations group by `label`, with `source` distinguishing instances. Infrastructure grouping depends on the category; for example, Redis replicas can share a station, while external services group by `source`. The homepage demo has its own display rules; its captions are not SDK fields.

Send related spans contiguously in dependency → backend → edge order. Record actual starts and inclusive durations so the waterfall can reconstruct timing. Child intervals belong within the measured parent, but overlapping calls may sum to more than their parent. Do not alter real measurements to make the totals fit. A single complete server span needs no other tiers or correlation ID.

A server cannot measure a browser's round trip. If you emit the edge span from
your backend, make it the widest interval you actually measured — the full
server-side hop including routing and middleware — and let the server span
cover only the handler. Do not invent a client round trip, and do not drop
`latency_ms` to sidestep the problem: missing durations are rejected. If you
have nothing wider than the handler to report, send the server span alone.
If an outer proxy supplies timing, use only values overwritten by that trusted proxy and received through the expected path. Label the result as server-side, not browser or CDN latency.

Two cautions. `source` is part of the metric aggregation grain, so when you
derive it from `Origin` or `Referer`, match those caller-controlled values
against an allowlist of hostnames you expect and collapse the rest to a single
value such as `web-other`.

For an outbound third-party HTTP call, send `event="external"` with
`span_kind="client"`. Keep the provider in `source` and the API action in
`operation_type`; this creates a source-keyed infrastructure station. The
incoming caller remains an `http` client span. If a request has no trusted
`Origin` or `Referer`, use a stable value such as `web-direct`; never substitute
your own API `Host` header.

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

Caller-owned mappings are never modified. JSON is serialized once in compact,
deterministic UTF-8 form. Automatic gzip starts at 1 KiB; configure
`compression="gzip"` or `compression="none"` to force either mode:

```python
client = TrafficWar(
    "tw_live_...",
    timeout=30,
    max_retries=3,
    compression="auto",
    compression_threshold=1024,
    flush_interval=1.0,
    max_queue_size=100_000,
    on_error=lambda error: print(f"automatic TrafficWar flush failed: {error}"),
)
```

The decoded JSON limit is 8 MiB and the transmitted-body limit is 2 MiB.

**Catalog registration note**: The Node SDK automatically registers observed
`event`/`label` pairs for visibility in the TrafficWar dashboard. The Python SDK
does not support automatic catalog registration. If your service requires
catalog visibility, consider using the Node SDK for that service, or update the
catalog manually via the backend API.

The client always writes each prepared batch as `<id>.json.gz` before sending.
The default is `~/.trafficwar/wal/python/<scope>/`, where the scope is a hash of
the working directory, ingest URL, and API key. Set `wal_dir` on either client
to override it. Use a writable, private directory on persistent storage, with
a separate path for each concurrent sender. The compression option controls
only HTTP encoding, not the gzip files on disk. On startup (when the event loop
starts the async client),
saved batches send before new ones, using the filename as the idempotency key.
Files are deleted only after a valid acknowledgement. Events still in memory
can be lost on exit, and the existing queue limit still applies. Monitor disk
space; old unacknowledged files are not evicted. Server deduplication is limited
to the lifetime of its idempotency receipt.

## Shutdown

Always call synchronous `close()` or await async `aclose()` during graceful
application shutdown:

```python
result = client.close()
print(result.accepted, len(result.batches))
```

Close stops automatic work and sends every queued event. It returns an
aggregate `FlushResult`: `accepted` is the number of events drained, and
`batches` contains one `IngestResult` per HTTP request. The synchronous worker
is a daemon thread, and the async client owns a background task; exiting
without closing can lose pending events or leak task/resource warnings.

`capture_batch(events)` remains as a deprecated compatibility alias. New code
passes the non-empty iterable directly to `capture(events)`.

## Retries and errors

The SDK prepares each HTTP batch once. Its compact JSON bytes, optional gzip
bytes, generated event IDs, and internal idempotency key stay stable across
bounded retries. Idempotency is an internal delivery detail rather than part of
the `capture` API.

The SDK retries transport and timeout failures plus HTTP 408, 425, 500, 502,
503, 504, 521, and 522 responses with exponential jitter and `Retry-After` support. The
default is three retries after the initial attempt. A retryable response asking
for more than 60 seconds is surfaced immediately as `ServerError`. HTTP 409 and
quota HTTP 429 responses are never retried.

An automatic delivery failure invokes optional `on_error`. The callback is
observational: the failed prepared batch remains queued. A later automatic
attempt, `close`, or `aclose` retries that same batch, and close surfaces an
error if delivery still fails.

## Errors

All SDK exceptions derive from `TrafficWarError`:

- `ValidationError` and `SerializationError`
- `TransportError`
- `APIError`, `AuthenticationError`, `ConflictError`, and `ServerError`
- `RateLimitError`
- `ResponseError` for malformed success or error responses

API errors retain the response body's `status`, HTTP `status_code`, parsed
`details`, `retry_after`, `ingest_id`, and `idempotency_key`. `RateLimitError`
also exposes `period`, `used`, `limit`, `remaining_events`, `batch_events`, and
`retry_after_secs`.

```python
from datetime import datetime, timezone

from trafficwar import RateLimitError

client.capture(
    {
        "event": "job.failed",
        "label": "Nightly job",
        "source": "worker-a",
        "operation_type": "job.run",
        "span_kind": "internal",
        "timestamp": datetime.now(timezone.utc),
        "latency_ms": 12.5,
        "status_code": 500,
    }
)

try:
    client.close()
except RateLimitError as exc:
    print(exc.period, exc.remaining_events, exc.retry_after)
```

## Custom HTTPX clients

Inject a configured HTTPX client for custom transports, proxies, certificates,
or instrumentation. TrafficWar does not close caller-owned clients.

```python
import httpx
from datetime import datetime, timezone
from trafficwar import TrafficWar

http = httpx.Client(http2=True)
trafficwar = TrafficWar("tw_live_...", http_client=http)
try:
    trafficwar.capture(
        {
            "event": "job_finished",
            "label": "Nightly job",
            "source": "worker-a",
            "operation_type": "job.run",
            "span_kind": "internal",
            "timestamp": datetime.now(timezone.utc),
            "latency_ms": 12.5,
        }
    )
finally:
    trafficwar.close()  # flushes the event and leaves `http` open
    http.close()
```

The SDK sends a standalone request containing only its own body and headers.
Defaults from an injected client's headers, cookies, query parameters, and
authentication are never merged into TrafficWar requests.

## License

MIT
