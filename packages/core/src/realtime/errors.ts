/**
 * Real-time (WebSocket) API error classes for the Soniox SDK
 * All real-time errors extend SonioxError
 */

import { SonioxError } from '../errors.js';
import type { RealtimeErrorCode } from '../types/errors.js';

/**
 * Base error class for all real-time (WebSocket) SDK errors
 *
 * @typeParam Raw - The type of {@link RealtimeError.raw}, where an API knows the
 *   shape of its error messages (for example `InteractionErrorMessage`)
 */
export class RealtimeError<Raw = unknown> extends SonioxError {
  /** Real-time error code */
  declare readonly code: RealtimeErrorCode;

  /**
   * Original response payload for debugging.
   * Contains the raw WebSocket message that caused the error.
   */
  readonly raw: Raw;

  constructor(message: string, code: RealtimeErrorCode = 'realtime_error', statusCode?: number, raw?: Raw) {
    super(message, code, statusCode);
    this.name = 'RealtimeError';
    // `raw` is optional only for errors without a message, whose `Raw` is `unknown`.
    this.raw = raw as Raw;
  }

  /**
   * The server's machine-readable `error_type`, when the error came from a
   * server message that had one (for example `interaction_not_found`).
   */
  get errorType(): string | undefined {
    const type = (this.raw as { error_type?: unknown } | null | undefined)?.error_type;
    return typeof type === 'string' ? type : undefined;
  }

  /**
   * Creates a human-readable string representation
   */
  override toString(): string {
    const parts = [`${this.name} [${this.code}]: ${this.message}`];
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
      ...(this.statusCode !== undefined && { statusCode: this.statusCode }),
      ...(this.raw !== undefined && { raw: this.raw }),
    };
  }
}

/**
 * Authentication error (401).
 * Thrown when the API key is invalid or expired.
 */
export class AuthError<Raw = unknown> extends RealtimeError<Raw> {
  constructor(message: string, statusCode?: number, raw?: Raw) {
    super(message, 'auth_error', statusCode, raw);
    this.name = 'AuthError';
  }
}

/**
 * Bad request error (400).
 * Thrown for invalid configuration or parameters.
 */
export class BadRequestError<Raw = unknown> extends RealtimeError<Raw> {
  constructor(message: string, statusCode?: number, raw?: Raw) {
    super(message, 'bad_request', statusCode, raw);
    this.name = 'BadRequestError';
  }
}

/**
 * Quota error (402, 429).
 * Thrown when rate limits are exceeded or quota is exhausted.
 */
export class QuotaError<Raw = unknown> extends RealtimeError<Raw> {
  constructor(message: string, statusCode?: number, raw?: Raw) {
    super(message, 'quota_exceeded', statusCode, raw);
    this.name = 'QuotaError';
  }
}

/**
 * Connection error.
 * Thrown for WebSocket connection failures and transport errors.
 */
export class ConnectionError extends RealtimeError {
  constructor(message: string, raw?: unknown) {
    super(message, 'connection_error', undefined, raw);
    this.name = 'ConnectionError';
  }
}

/**
 * Network error.
 * Thrown for server-side network issues (408, 500, 503).
 */
export class NetworkError<Raw = unknown> extends RealtimeError<Raw> {
  constructor(message: string, statusCode?: number, raw?: Raw) {
    super(message, 'network_error', statusCode, raw);
    this.name = 'NetworkError';
  }
}

/**
 * Abort error.
 * Thrown when an operation is cancelled via AbortSignal.
 */
export class AbortError extends RealtimeError {
  constructor(message = 'Operation aborted') {
    super(message, 'aborted');
    this.name = 'AbortError';
  }
}

/**
 * State error.
 * Thrown when an operation is attempted in an invalid state.
 */
export class StateError extends RealtimeError {
  constructor(message: string) {
    super(message, 'state_error');
    this.name = 'StateError';
  }
}

/**
 * Whether an error is safe to retry via automatic reconnection.
 *
 * Retriable: {@link ConnectionError}, {@link NetworkError} (transient transport/server issues).
 * Non-retriable: {@link AuthError}, {@link BadRequestError}, {@link QuotaError},
 * {@link AbortError}, {@link StateError} (permanent or user-initiated).
 */
export function isRetriableError(error: unknown): boolean {
  return error instanceof ConnectionError || error instanceof NetworkError;
}

/**
 * Map a Soniox error response to a typed error class.
 *
 * @param response - Error response from the WebSocket
 * @returns Appropriate error subclass, with the response as `raw`
 */
export function mapErrorResponse<Raw extends { error_code?: number | undefined; error_message?: string | undefined }>(
  response: Raw
): RealtimeError<Raw> {
  const { error_code, error_message } = response;
  const message = error_message ?? 'Unknown error';

  switch (error_code) {
    case 401:
      return new AuthError(message, error_code, response);

    case 400:
      return new BadRequestError(message, error_code, response);

    case 402:
    case 429:
      return new QuotaError(message, error_code, response);

    case 408:
    case 500:
    case 503:
      return new NetworkError(message, error_code, response);

    default:
      return new RealtimeError(message, 'realtime_error', error_code, response);
  }
}
