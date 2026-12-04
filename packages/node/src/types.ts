export type JsonPrimitive = string | number | boolean | null;

export type JsonValue =
  | JsonPrimitive
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export type SpanKind =
  | "server"
  | "client"
  | "producer"
  | "consumer"
  | "internal";

type OpenString<T extends string> =
  | T
  | (string & Record<never, never>);

export type EventCategory = OpenString<
  "http" | "database" | "redis" | "s3" | "external"
>;

export type OperationType = OpenString<
  | "route.handler"
  | "http.request"
  | "postgres.select"
  | "postgres.insert"
  | "postgres.update"
  | "postgres.delete"
  | "redis.get"
  | "redis.incr"
  | "s3.get_object"
  | "s3.put_object"
  | "s3.head_object"
>;

export type KnownS3Provider = "aws-s3" | "ovh-s3" | "minio";

/**
 * An S3 provider alias, optionally qualified as `<bucket>.<provider>`.
 * Examples: `ovh-s3`, `assets.ovh-s3`, `receipts.aws-s3`.
 * The dot is reserved as the bucket/provider separator.
 */
export type S3Source = OpenString<
  KnownS3Provider | `${string}.${KnownS3Provider}`
>;

/**
 * One TrafficWar event. Field names intentionally match the ingest wire
 * contract. Account and service identity are always derived from the API key.
 */
export interface TrafficWarEvent {
  /** Category: `http` for incoming requests; `external` for outbound HTTP; `database`, `redis`, or `s3` for native dependencies. Custom categories are accepted. */
  event: EventCategory;
  /** UUID for this event only. Omit for a generated UUIDv7. Use `trace_id`, not this field, to link spans. */
  event_id?: string;
  /** Actual start of this span, recorded before work: RFC3339, integer Unix epoch milliseconds, or `Date`. No capture-time default. */
  timestamp: string | number | Date;
  /** Inclusive elapsed milliseconds measured with a monotonic clock. Must be finite and nonnegative; zero is not a placeholder. */
  latency_ms: number;
  /** Optional JSON diagnostics or metadata. Redact sensitive values before capture. Does not classify errors. */
  properties?: JsonValue;
  /** Optional caller user-agent string, not a stable actor or device ID. */
  user_agent?: string;
  /** Stable request operation, e.g. `GET /users/:id` or `Checkout`. Use the same label across its spans. No raw IDs or query strings. */
  label: string;
  /** Optional caller IP for enrichment. Omit unless needed and permitted. */
  ip?: string;
  /**
   * Stable origin, emitter, or dependency alias, e.g. `web-direct`, `backend-a`,
   * or `payment-gateway`. Not a route label or the API-key-selected service.
   * For `http`, source rules can override `span_kind` in SpaceWar. Use a plain
   * backend alias for handlers; an `https://` source selects Edge.
   * For S3 use `ovh-s3` or `<bucket>.<provider>` such as `assets.ovh-s3`.
   */
  source: string;
  /** Optional caller country for geo enrichment, e.g. `US`. */
  country?: string;
  /** Optional caller city for geo enrichment. */
  city?: string;
  /** One nonblank request ID shared by related spans. Omit for a standalone event. A batch alone does not link spans. */
  trace_id?: string;
  /** Optional stable, pseudonymous actor ID. Not the request, device, or account ID; never send raw email. */
  distinct_id?: string;
  /** Optional matched route template, e.g. `/users/:id`. Do not include query strings, fragments, or raw parameter values. */
  path?: string;
  /** Required for `http`; also send for outbound HTTP (`external`). A 1–64-character HTTP token, trimmed and uppercased. */
  http_method?: string;
  /** Nonblank, redacted failure message. Use this or `error_code` for HTTP failures without a response. */
  error?: string;
  /** Legacy server fallback for `error`. Does not satisfy SDK HTTP outcome validation; use `error` or `error_code`. */
  exception?: string;
  /** Stable, nonblank failure code, e.g. `UPSTREAM_TIMEOUT`. Does not need a fabricated status for a response-less failure. */
  error_code?: string;
  /** Role in the measured work, e.g. `server` for a handler or `client` for a dependency call. Does not override HTTP source placement. */
  span_kind: SpanKind;
  /** Concrete work for this span, e.g. `route.handler`, `postgres.select`, or `s3.get_object`. Does not select a tier. */
  operation_type: OperationType;
  /** Actual HTTP response status, including on outbound calls. Codes >= 400 mark errors. Omit if no response and set `error` or `error_code`. */
  status_code?: number;
}

export type CompressionMode = "auto" | "gzip" | "none";

export type TrafficWarFetch = (
  input: string,
  init: RequestInit,
) => Promise<Response>;

export type TrafficWarErrorHandler = (
  error: unknown,
) => void | Promise<void>;

export interface TrafficWarQueueOptions {
  /** Delay from the first pending event before an automatic flush. */
  flushIntervalMs?: number;
  /** Maximum number of unacknowledged events held by this client. */
  maxQueueSize?: number;
  /** Receives automatic event-delivery and catalog-registration errors. */
  onError?: TrafficWarErrorHandler;
}

export interface TrafficWarOptions extends TrafficWarQueueOptions {
  apiKey: string;
  baseUrl?: string | URL;
  /** Print batch lifecycle diagnostics without event payloads or credentials. */
  debug?: boolean;
  /** Log successfully registered new event/label pairs. Defaults to false. */
  verbose?: boolean;
  timeoutMs?: number;
  maxRetries?: number;
  /** Override the always-on WAL directory; dedicate it to this sender and destination. */
  walDir?: string;
  compression?: CompressionMode;
  compressionThresholdBytes?: number;
  fetch?: TrafficWarFetch;
}

export interface IngestResult {
  status: "ok";
  accepted: number;
  ingestId: string;
  idempotencyKey: string;
}

export interface FlushResult {
  accepted: number;
  batches: readonly IngestResult[];
}
