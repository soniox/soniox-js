/**
 * Error codes for Real-time (WebSocket) API errors
 */
export type RealtimeErrorCode =
  | 'auth_error'
  | 'bad_request'
  | 'quota_exceeded'
  | 'connection_error'
  | 'network_error'
  | 'aborted'
  | 'state_error'
  | 'realtime_error';

/**
 * Error codes for HTTP client errors
 */
export type HttpErrorCode = 'network_error' | 'timeout' | 'aborted' | 'http_error' | 'parse_error';

/**
 * HTTP methods supported by the client
 */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';

/**
 * One problem with a field of a REST request, from the `validation_errors` of
 * the API's error response.
 */
export interface HttpValidationError {
  /** The type of the problem, such as `missing` or `value_error`. The set is open. */
  error_type?: string;
  /** The path of the field with the problem, such as `tools.0.name`. */
  location?: string;
  /** A human-readable explanation of the problem. */
  message: string;
}

/**
 * Error details for SonioxHttpError
 */
export interface HttpErrorDetails {
  code: HttpErrorCode;
  message: string;
  url: string;
  method: HttpMethod;
  statusCode?: number | undefined;
  headers?: Record<string, string> | undefined;
  /** Response body text (capped at 4KB) */
  bodyText?: string | undefined;
  cause?: unknown;
}

/**
 * All possible SDK error codes (real-time + HTTP-specific codes)
 */
export type SonioxErrorCode = RealtimeErrorCode | 'soniox_error' | HttpErrorCode;
