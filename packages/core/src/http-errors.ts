/**
 * HTTP error handling for the Soniox SDK.
 *
 * Lives in `@soniox/core` so it can be shared by the browser-safe
 * `TtsRestClient` and the Node `HttpClient`. `@soniox/node` re-exports
 * these symbols for backwards compatibility.
 */

import { SonioxError } from './errors.js';
import type { HttpErrorCode, HttpErrorDetails, HttpMethod, HttpValidationError } from './types/errors.js';

/** Maximum body text length to include in error details (4KB) */
const MAX_BODY_TEXT_LENGTH = 4096;

/**
 * HTTP error class for all HTTP-related failures (REST API).
 *
 * Thrown when HTTP requests fail due to network issues, timeouts,
 * server errors, or response parsing failures.
 */
export class SonioxHttpError extends SonioxError {
  /** Categorized HTTP error code */
  declare readonly code: HttpErrorCode;
  /** Request URL */
  readonly url: string;
  /** HTTP method */
  readonly method: HttpMethod;
  /** Response headers (only for http_error) */
  readonly headers: Record<string, string> | undefined;
  /** Response body text, capped at 4KB (only for http_error/parse_error) */
  readonly bodyText: string | undefined;

  constructor(details: HttpErrorDetails) {
    super(details.message, details.code, details.statusCode, details.cause);
    this.name = 'SonioxHttpError';
    this.url = details.url;
    this.method = details.method;
    this.headers = details.headers;
    this.bodyText = details.bodyText;
  }

  /**
   * The API's machine-readable `error_type` from the response body, when it has
   * one (for example `interaction_in_progress`). Branch on this, not on `message`.
   */
  get errorType(): string | undefined {
    if (this.bodyText === undefined) return undefined;
    try {
      const type = (JSON.parse(this.bodyText) as { error_type?: unknown } | null)?.error_type;
      return typeof type === 'string' ? type : undefined;
    } catch {
      // A body cut at 4 KB is no longer JSON. The top-level `error_type` comes
      // before `validation_errors`, whose items have their own.
      return /"error_type"\s*:\s*"([^"]+)"/.exec(this.bodyText)?.[1];
    }
  }

  /**
   * The API's human-readable `message` from the response body, when it has one.
   * The text may change between releases; branch on {@link errorType} instead.
   */
  get apiMessage(): string | undefined {
    const body = parseBody(this.bodyText);
    return typeof body?.message === 'string' ? body.message : undefined;
  }

  /**
   * The API's `validation_errors` from the response body (one item per problem
   * with a field of the request), when it has them. Undefined when the body has
   * none or was cut at 4 KB.
   */
  get validationErrors(): HttpValidationError[] | undefined {
    return readValidationErrors(parseBody(this.bodyText));
  }

  /**
   * Creates a human-readable string representation
   */
  override toString(): string {
    const parts = [`SonioxHttpError [${this.code}]: ${this.message}`];
    parts.push(`  Method: ${this.method}`);
    parts.push(`  URL: ${this.url}`);
    if (this.statusCode !== undefined) {
      parts.push(`  Status: ${this.statusCode}`);
    }
    return parts.join('\n');
  }

  /**
   * Converts to a plain object for logging/serialization
   */
  override toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      url: this.url,
      method: this.method,
      ...(this.statusCode !== undefined && { statusCode: this.statusCode }),
      ...(this.headers !== undefined && { headers: this.headers }),
      ...(this.bodyText !== undefined && { bodyText: this.bodyText }),
    };
  }
}

/**
 * Creates a network error
 */
export function createNetworkError(url: string, method: HttpMethod, cause: unknown): SonioxHttpError {
  const message = cause instanceof Error ? cause.message : 'Network request failed';
  return new SonioxHttpError({
    code: 'network_error',
    message: `Network error: ${message}`,
    url,
    method,
    cause,
  });
}

/**
 * Creates a timeout error
 */
export function createTimeoutError(url: string, method: HttpMethod, timeoutMs: number): SonioxHttpError {
  return new SonioxHttpError({
    code: 'timeout',
    message: `Request timed out after ${timeoutMs}ms`,
    url,
    method,
  });
}

/**
 * Creates an abort error
 */
export function createAbortError(url: string, method: HttpMethod, cause?: unknown): SonioxHttpError {
  return new SonioxHttpError({
    code: 'aborted',
    message: 'Request was aborted',
    url,
    method,
    cause,
  });
}

/**
 * Creates an HTTP error (non-2xx status)
 */
export function createHttpError(
  url: string,
  method: HttpMethod,
  statusCode: number,
  headers: Record<string, string>,
  bodyText: string
): SonioxHttpError {
  const cappedBody = truncateBodyText(bodyText);
  return new SonioxHttpError({
    code: 'http_error',
    message: httpErrorMessage(statusCode, parseBody(bodyText)),
    url,
    method,
    statusCode,
    headers,
    bodyText: cappedBody,
  });
}

type ErrorBody = { message?: unknown; validation_errors?: unknown };

function parseBody(bodyText: string | undefined): ErrorBody | undefined {
  if (bodyText === undefined) return undefined;
  try {
    const body: unknown = JSON.parse(bodyText);
    return body !== null && typeof body === 'object' && !Array.isArray(body) ? body : undefined;
  } catch {
    return undefined;
  }
}

function readValidationErrors(body: ErrorBody | undefined): HttpValidationError[] | undefined {
  if (!Array.isArray(body?.validation_errors)) return undefined;
  return body.validation_errors.filter(
    (item): item is HttpValidationError =>
      item !== null && typeof item === 'object' && typeof (item as { message?: unknown }).message === 'string'
  );
}

/**
 * The message of an `http_error`: the API's `message`, followed by
 * `location: message` for each validation error; `HTTP <status>` when the body
 * has neither.
 */
function httpErrorMessage(statusCode: number, body: ErrorBody | undefined): string {
  const message = typeof body?.message === 'string' && body.message !== '' ? body.message : `HTTP ${statusCode}`;
  const problems = (readValidationErrors(body) ?? []).map((item) =>
    item.location ? `${item.location}: ${item.message}` : item.message
  );
  return problems.length > 0 ? `${message} (${problems.join('; ')})` : message;
}

/**
 * Creates a parse error (invalid JSON, etc.)
 */
export function createParseError(url: string, method: HttpMethod, bodyText: string, cause: unknown): SonioxHttpError {
  const message = cause instanceof Error ? cause.message : 'Failed to parse response';
  const cappedBody = truncateBodyText(bodyText);
  return new SonioxHttpError({
    code: 'parse_error',
    message: `Parse error: ${message}`,
    url,
    method,
    bodyText: cappedBody,
    cause,
  });
}

/**
 * Truncates body text to the maximum allowed length
 */
function truncateBodyText(text: string): string {
  if (text.length <= MAX_BODY_TEXT_LENGTH) {
    return text;
  }
  return text.slice(0, MAX_BODY_TEXT_LENGTH) + '... [truncated]';
}

/**
 * Type guard to check if an error is an AbortError
 */
export function isAbortError(error: unknown): boolean {
  if (error instanceof Error) {
    return error.name === 'AbortError' || error.name === 'TimeoutError';
  }
  return false;
}

/**
 * Type guard to check if an error is any SonioxError (base class).
 * This catches all SDK errors including HTTP and real-time errors.
 */
export function isSonioxError(error: unknown): error is SonioxError {
  return error instanceof SonioxError;
}

/**
 * Type guard to check if an error is a SonioxHttpError
 */
export function isSonioxHttpError(error: unknown): error is SonioxHttpError {
  return error instanceof SonioxHttpError;
}

/**
 * Checks if an error is a 404 Not Found error
 */
export function isNotFoundError(error: unknown): boolean {
  return isSonioxHttpError(error) && error.statusCode === 404;
}
