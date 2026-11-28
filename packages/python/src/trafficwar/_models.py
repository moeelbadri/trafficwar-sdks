from __future__ import annotations

from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Callable, Literal, Optional, TypedDict, Union

JSONPrimitive = Union[str, int, float, bool, None]
JSONValue = Union[JSONPrimitive, list["JSONValue"], dict[str, "JSONValue"]]
Timestamp = Union[str, int, float, datetime]
SpanKind = Literal["server", "client", "producer", "consumer", "internal"]


class _RequiredEvent(TypedDict):
    event: str
    """Category: http for incoming requests, external for outbound HTTP, or a native dependency."""
    label: str
    """Stable operation or route template; share it across the request's spans."""
    source: str
    """Stable origin, emitter, or dependency alias. HTTP sources can override span_kind."""
    operation_type: str
    """Work performed, such as route.handler or postgres.select. Does not select a tier."""
    span_kind: SpanKind
    """Role, such as server for a handler or client for an outbound call."""
    timestamp: Timestamp
    """Actual span start: RFC3339, Unix epoch milliseconds, or timezone-aware datetime."""
    latency_ms: float
    """Inclusive elapsed milliseconds from a monotonic clock; finite and nonnegative."""


class Event(_RequiredEvent, total=False):
    """One measured span. The API key selects the account and service, not event fields.

    For S3 events, ``source`` is a provider alias such as ``ovh-s3``. Use the
    reserved ``<bucket>.<provider>`` form, such as ``assets.ovh-s3``, only when
    separate bucket stations are useful. ``operation_type`` remains the S3
    action, such as ``s3.get_object``.
    """

    event_id: str
    """UUID for one event, not a trace. Omit for a generated UUIDv7."""
    properties: JSONValue
    """Redacted JSON metadata or diagnostics. Does not classify errors."""
    user_agent: str
    """Caller user-agent string, not an actor or device ID."""
    ip: str
    """Caller IP for enrichment. Omit unless needed and permitted."""
    country: str
    """Caller country for geo enrichment, e.g. US."""
    city: str
    """Caller city for geo enrichment."""
    trace_id: str
    """Nonblank request ID shared by related spans. Omit for a standalone event."""
    distinct_id: str
    """Stable pseudonymous actor ID, not an email, request ID, or device ID."""
    path: str
    """Matched route template, without raw parameters, query strings, or fragments."""
    http_method: str
    """Required for http; also send for outbound HTTP. Trimmed and uppercased."""
    error: str
    """Nonblank, redacted failure message; can stand in for a missing response status."""
    exception: str
    """Legacy server fallback for error. Does not satisfy SDK HTTP outcome validation."""
    error_code: str
    """Stable failure code, e.g. UPSTREAM_TIMEOUT, including when no response exists."""
    status_code: int
    """Actual HTTP status; >= 400 marks failure. With no response, use error or error_code."""


@dataclass(frozen=True)
class IngestResult:
    """The server acknowledgement for a durably accepted ingest call."""

    status: Literal["ok"]
    accepted: int
    ingest_id: str
    idempotency_key: str


@dataclass(frozen=True)
class FlushResult:
    """The aggregate acknowledgement for one queue drain."""

    accepted: int
    batches: tuple[IngestResult, ...]


@dataclass(frozen=True)
class PreparedRequest:
    path: str
    body: bytes
    idempotency_key: str
    content_encoding: Optional[str]
    expected_accepted: int
    events: tuple[dict[str, Any], ...]


EventInput = Union[Mapping[str, Any], Iterable[Mapping[str, Any]]]
ErrorHandler = Callable[[Exception], None]
