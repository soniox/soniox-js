import type { HttpClient } from '../http/client.js';
import { isNotFoundError } from '../http/errors.js';
import type {
  CreateTranscriptionOptions,
  ISonioxTranscript,
  ISonioxTranscription,
  ISonioxTranslationJob,
  ListTranscriptionsOptions,
  ListTranscriptionsResponse,
  TranscriptionsCountResponse,
  DeleteAllTranscriptionsOptions,
  SegmentTranscriptOptions,
  SonioxTranscriptionData,
  SonioxTranslation,
  TranscribeFromFileIdOptions,
  TranscribeFromFileOptions,
  TranscribeFromUrlOptions,
  TranscribeOptions,
  TranscriptionIdentifier,
  TranscriptionStatus,
  TranscriptResponse,
  TranscriptSegment,
  TranscriptToken,
  TranscriptionContext,
  TranslateFromTranscriptMode,
  TranslateOptions,
  TranslationConfig,
  UploadFileInput,
  WaitOptions,
} from '../types/public/index.js';

import type { SonioxFilesAPI } from './files.js';
import { nextCursor } from './pagination.js';
import { segmentTokens } from './segments.js';
import { translateFromTranscript } from './translation.js';

/**
 * Minimum polling interval in ms
 */
const MIN_POLL_INTERVAL_MS = 1000;

/**
 * Default polling interval in ms
 */
const DEFAULT_POLL_INTERVAL_MS = 1000;

/**
 * Default timeout for waiting in ms (5 minutes)
 */
const DEFAULT_TIMEOUT_MS = 300000;

/**
 * Helper to sleep for a given number of ms, interruptible by abort signal
 */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Transcription wait aborted'));
      return;
    }

    const timeoutId = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);

    function onAbort() {
      clearTimeout(timeoutId);
      reject(new Error('Transcription wait aborted'));
    }

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Helper to extract transcription ID from a TranscriptionIdentifier
 */
function getTranscriptionId(transcription: TranscriptionIdentifier): string {
  return typeof transcription === 'string' ? transcription : transcription.id;
}

/**
 * Creates an AbortSignal that fires when either the timeout expires or the provided signal aborts
 * Returns the signal and a cleanup function to clear the timeout
 */
function createTimeoutSignal(
  timeout_ms: number | undefined,
  signal: AbortSignal | undefined
): { signal: AbortSignal | undefined; cleanup: () => void } {
  // No timeout and no signal - return undefined
  if (timeout_ms === undefined && signal === undefined) {
    return { signal: undefined, cleanup: () => {} };
  }

  // Only user signal, no timeout
  if (timeout_ms === undefined) {
    return { signal, cleanup: () => {} };
  }

  if (!Number.isFinite(timeout_ms) || timeout_ms <= 0) {
    throw new Error('timeout_ms must be a finite positive number');
  }

  // Create timeout-based abort controller
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => {
    timeoutController.abort(new Error(`Operation timed out after ${timeout_ms}ms`));
  }, timeout_ms);

  const cleanup = () => clearTimeout(timeoutId);

  // Only timeout, no user signal
  if (signal === undefined) {
    return { signal: timeoutController.signal, cleanup };
  }

  // Both timeout and user signal - combine them
  const combinedController = new AbortController();

  const onAbort = () => {
    cleanup();
    timeoutController.signal.removeEventListener('abort', onTimeout);
    combinedController.abort(signal.reason ?? new Error('Operation aborted'));
  };

  const onTimeout = () => {
    signal.removeEventListener('abort', onAbort);
    combinedController.abort(timeoutController.signal.reason);
  };

  if (signal.aborted) {
    cleanup();
    combinedController.abort(signal.reason ?? new Error('Operation aborted'));
  } else {
    signal.addEventListener('abort', onAbort, { once: true });
    timeoutController.signal.addEventListener('abort', onTimeout, { once: true });
  }

  return {
    signal: combinedController.signal,
    cleanup: () => {
      cleanup();
      signal.removeEventListener('abort', onAbort);
      timeoutController.signal.removeEventListener('abort', onTimeout);
    },
  };
}

/**
 * Groups contiguous tokens into segments based on specified grouping keys.
 * A new segment starts when any of the `group_by` fields changes
 *
 * @param tokens - Array of transcript tokens to segment
 * @param options - Segmentation options
 * @param options.group_by - Fields to group by (default: ['speaker', 'language'])
 * @returns Array of segments with combined text and timing
 *
 * @example
 * ```typescript
 * const transcript = await transcription.getTranscript();
 *
 * // Group by both speaker and language (default)
 * const segments = segmentTranscript(transcript.tokens);
 *
 * // Group by speaker only
 * const bySpeaker = segmentTranscript(transcript.tokens, { group_by: ['speaker'] });
 *
 * // Group by language only
 * const byLanguage = segmentTranscript(transcript.tokens, { group_by: ['language'] });
 *
 * for (const seg of segments) {
 *     console.log(`[Speaker ${seg.speaker}] ${seg.text}`);
 * }
 * ```
 */
export function segmentTranscript(
  tokens: TranscriptToken[],
  options: SegmentTranscriptOptions = {}
): TranscriptSegment[] {
  return segmentTokens(tokens, options, buildSegment);
}

/**
 * Helper to build a segment from a list of tokens.
 *
 * `start_ms` / `end_ms` are populated from the first/last tokens that carry
 * timestamps. Translation tokens have no timing, so a translation-only
 * segment ends up without timestamps.
 */
function buildSegment(
  tokens: TranscriptToken[],
  speaker: string | null | undefined,
  language: string | null | undefined
): TranscriptSegment {
  if (tokens.length === 0) {
    throw new Error('Cannot build segment from an empty token array');
  }

  const text = tokens.map((t) => t.text).join('');
  let start_ms: number | undefined;
  let end_ms: number | undefined;

  for (const token of tokens) {
    if (start_ms === undefined && token.start_ms !== undefined) {
      start_ms = token.start_ms;
    }
    if (token.end_ms !== undefined) {
      end_ms = token.end_ms;
    }
  }

  return {
    text,
    ...(start_ms !== undefined && { start_ms }),
    ...(end_ms !== undefined && { end_ms }),
    ...(speaker != null && { speaker }),
    ...(language != null && { language }),
    tokens,
  };
}

/**
 * A Transcript result containing the transcribed text and tokens.
 */
export class SonioxTranscript implements ISonioxTranscript {
  /**
   * Unique identifier of the transcription this transcript belongs to.
   */
  readonly id: string;

  /**
   * Complete transcribed text content.
   */
  readonly text: string;

  /**
   * List of detailed token information with timestamps and metadata.
   */
  readonly tokens: TranscriptToken[];

  constructor(data: TranscriptResponse) {
    this.id = data.id;
    this.text = data.text;
    this.tokens = data.tokens;
  }

  /**
   * Groups tokens into segments based on specified grouping keys.
   *
   * A new segment starts when any of the `group_by` fields changes.
   *
   * @param options - Segmentation options
   * @param options.group_by - Fields to group by (default: ['speaker', 'language'])
   * @returns Array of segments with combined text and timing
   *
   * @example
   * ```typescript
   * const transcript = await transcription.getTranscript();
   *
   * // Group by both speaker and language (default)
   * const segments = transcript.segments();
   *
   * // Group by speaker only
   * const bySpeaker = transcript.segments({ group_by: ['speaker'] });
   *
   * for (const s of segments) {
   *     console.log(`[Speaker ${s.speaker}] ${s.text}`);
   * }
   * ```
   */
  segments(options?: SegmentTranscriptOptions): TranscriptSegment[] {
    return segmentTranscript(this.tokens, options);
  }
}

/**
 * A Transcription instance
 */
export class SonioxTranscription implements ISonioxTranscription {
  /**
   * Unique identifier of the transcription.
   */
  readonly id: string;

  /**
   * Current status of the transcription.
   */
  readonly status: TranscriptionStatus;

  /**
   * UTC timestamp when the transcription was created.
   */
  readonly created_at: string;

  /**
   * Speech-to-text model used.
   */
  readonly model: string;

  /**
   * URL of the audio file being transcribed.
   */
  readonly audio_url: string | null | undefined;

  /**
   * ID of the uploaded file being transcribed.
   */
  readonly file_id: string | null | undefined;

  /**
   * Name of the file being transcribed.
   */
  readonly filename: string;

  /**
   * Expected languages in the audio.
   */
  readonly language_hints: string[] | undefined;

  /**
   * When true, speakers are identified and separated in the transcription output.
   */
  readonly enable_speaker_diarization: boolean;

  /**
   * When true, language is detected for each part of the transcription.
   */
  readonly enable_language_identification: boolean;

  /**
   * Duration of the audio in milliseconds. Only available after processing begins.
   */
  readonly audio_duration_ms: number | null | undefined;

  /**
   * Error type if transcription failed.
   */
  readonly error_type: string | null | undefined;

  /**
   * Error message if transcription failed.
   */
  readonly error_message: string | null | undefined;

  /**
   * URL to receive webhook notifications.
   */
  readonly webhook_url: string | null | undefined;

  /**
   * Name of the authentication header sent with webhook notifications.
   */
  readonly webhook_auth_header_name: string | null | undefined;

  /**
   * Authentication header value (masked).
   */
  readonly webhook_auth_header_value: string | null | undefined;

  /**
   * HTTP status code received when webhook was delivered.
   */
  readonly webhook_status_code: number | null | undefined;

  /**
   * Optional tracking identifier.
   */
  readonly client_reference_id: string | null | undefined;

  /**
   * Additional context provided for the transcription.
   */
  readonly context: TranscriptionContext | null | undefined;

  /**
   * Pre-fetched transcript. Only available when using `transcribe()` with `wait: true`,
   * `fetch_transcript !== false`, and the transcription completed successfully
   */
  readonly transcript: SonioxTranscript | null | undefined;

  constructor(
    data: SonioxTranscriptionData,
    protected readonly _http: HttpClient,
    transcript?: SonioxTranscript | null
  ) {
    this.id = data.id;
    this.status = data.status;
    this.created_at = data.created_at;
    this.model = data.model;
    this.audio_url = data.audio_url;
    this.file_id = data.file_id;
    this.filename = data.filename;
    this.language_hints = data.language_hints ?? undefined;
    this.enable_speaker_diarization = data.enable_speaker_diarization;
    this.enable_language_identification = data.enable_language_identification;
    this.audio_duration_ms = data.audio_duration_ms;
    this.error_type = data.error_type;
    this.error_message = data.error_message;
    this.webhook_url = data.webhook_url;
    this.webhook_auth_header_name = data.webhook_auth_header_name;
    this.webhook_auth_header_value = data.webhook_auth_header_value;
    this.webhook_status_code = data.webhook_status_code;
    this.client_reference_id = data.client_reference_id;
    this.context = data.context;
    this.transcript = transcript;
  }

  /**
   * Returns the raw data for this transcription.
   */
  toJSON(): SonioxTranscriptionData {
    return {
      id: this.id,
      status: this.status,
      created_at: this.created_at,
      model: this.model,
      audio_url: this.audio_url,
      file_id: this.file_id,
      filename: this.filename,
      language_hints: this.language_hints,
      enable_speaker_diarization: this.enable_speaker_diarization,
      enable_language_identification: this.enable_language_identification,
      audio_duration_ms: this.audio_duration_ms,
      error_type: this.error_type,
      error_message: this.error_message,
      webhook_url: this.webhook_url,
      webhook_auth_header_name: this.webhook_auth_header_name,
      webhook_auth_header_value: this.webhook_auth_header_value,
      webhook_status_code: this.webhook_status_code,
      client_reference_id: this.client_reference_id,
      context: this.context,
    };
  }

  /**
   * Permanently deletes this transcription.
   * This operation is idempotent - succeeds even if the transcription doesn't exist.
   *
   * @throws {@link SonioxHttpError} On API errors (except 404)
   *
   * @example
   * ```typescript
   * const transcription = await client.stt.get('550e8400-e29b-41d4-a716-446655440000');
   * await transcription.delete();
   * ```
   */
  async delete(): Promise<void> {
    try {
      await this._http.request<null>({
        method: 'DELETE',
        path: `/v1/transcriptions/${this.id}`,
      });
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
    }
  }

  /**
   * Permanently deletes this transcription and its associated file (if any).
   * This operation is idempotent - succeeds even if resources don't exist.
   *
   * @throws {@link SonioxHttpError} On API errors (except 404)
   *
   * @example
   * ```typescript
   * // Clean up both transcription and uploaded file
   * const transcription = await client.stt.transcribe({
   *     model: 'stt-async-v6',
   *     file: buffer,
   *     wait: true,
   * });
   * // ... use transcription ...
   * await transcription.destroy(); // Deletes both transcription and file
   * ```
   */
  async destroy(): Promise<void> {
    // Delete the transcription first
    await this.delete();

    // Delete the associated file if present
    if (this.file_id) {
      try {
        await this._http.request<null>({
          method: 'DELETE',
          path: `/v1/files/${this.file_id}`,
        });
      } catch (error) {
        if (!isNotFoundError(error)) {
          throw error;
        }
      }
    }
  }

  /**
   * Retrieves the full transcript text and tokens for this transcription.
   * Only available for successfully completed transcriptions.
   *
   * Returns cached transcript if available (when using `transcribe()` with `wait: true`).
   * Use `force: true` to bypass the cache and fetch fresh data from the API.
   *
   * @param options - Optional settings
   * @param options.force - If true, bypasses cached transcript and fetches from API
   * @param options.signal - Optional AbortSignal for request cancellation
   * @returns The transcript with text and detailed tokens, or null if not found.
   * @throws {@link SonioxHttpError} On API errors (except 404).
   *
   * @example
   * ```typescript
   * const transcription = await client.stt.get('550e8400-e29b-41d4-a716-446655440000');
   * if (transcription) {
   *     const transcript = await transcription.getTranscript();
   *     if (transcript) {
   *         console.log(transcript.text);
   *     }
   * }
   *
   * // Force re-fetch from API
   * const freshTranscript = await transcription.getTranscript({ force: true });
   * ```
   */
  async getTranscript(options?: { force?: boolean; signal?: AbortSignal }): Promise<SonioxTranscript | null> {
    const { force, signal } = options ?? {};

    // Return cached transcript if available (null means transcription failed, undefined means not fetched)
    if (!force && this.transcript !== undefined) {
      return this.transcript;
    }

    try {
      const response = await this._http.request<TranscriptResponse>({
        method: 'GET',
        path: `/v1/transcriptions/${this.id}/transcript`,
        ...(signal && { signal }),
      });
      return new SonioxTranscript(response.data);
    } catch (error) {
      if (isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Re-fetches this transcription to get the latest status.
   * @param signal - Optional AbortSignal for request cancellation.
   * @returns A new SonioxTranscription instance with updated data.
   * @throws {@link SonioxHttpError}
   *
   * @example
   * ```typescript
   * let transcription = await client.stt.get('550e8400-e29b-41d4-a716-446655440000');
   * transcription = await transcription.refresh();
   * console.log(transcription.status);
   * ```
   */
  async refresh(signal?: AbortSignal): Promise<SonioxTranscription> {
    const response = await this._http.request<SonioxTranscriptionData>({
      method: 'GET',
      path: `/v1/transcriptions/${this.id}`,
      ...(signal && { signal }),
    });
    return new SonioxTranscription(response.data, this._http);
  }

  /**
   * Waits for the transcription to complete or fail.
   * Polls the API at the specified interval until the status is 'completed' or 'error'.
   *
   * @param options - Wait options including polling interval, timeout, and callbacks.
   * @returns The completed or errored transcription.
   * @throws `Error` If the wait times out or is aborted.
   * @throws {@link SonioxHttpError} On API errors.
   *
   * @example
   * ```typescript
   * const transcription = await client.stt.create({
   *     model: 'stt-async-v6',
   *     audio_url: 'https://soniox.com/media/examples/coffee_shop.mp3',
   * });
   *
   * // Simple wait
   * const completed = await transcription.wait();
   *
   * // Wait with progress callback
   * const completed = await transcription.wait({
   *     interval_ms: 2000,
   *     on_status_change: (status) => console.log(`Status: ${status}`),
   * });
   * ```
   */
  async wait(options: WaitOptions = {}): Promise<SonioxTranscription> {
    const {
      interval_ms: requestedInterval = DEFAULT_POLL_INTERVAL_MS,
      timeout_ms = DEFAULT_TIMEOUT_MS,
      on_status_change,
      signal,
    } = options;

    // Enforce minimum polling interval
    const interval_ms = Math.max(requestedInterval, MIN_POLL_INTERVAL_MS);

    // If already completed or errored, return immediately
    if (this.status !== 'queued' && this.status !== 'processing') {
      return this;
    }

    // Check abort signal before any network calls
    if (signal?.aborted) {
      throw new Error('Transcription wait aborted');
    }

    const startTime = Date.now();

    // Helper to check timeout
    const checkTimeout = () => {
      if (Date.now() - startTime > timeout_ms) {
        throw new Error(`Transcription wait timed out after ${timeout_ms}ms`);
      }
    };

    // Check timeout before initial refresh
    checkTimeout();

    let lastStatus = this.status as TranscriptionStatus;
    let current = await this.refresh(signal);

    while (current.status === 'queued' || current.status === 'processing') {
      // Notify on status change
      if (current.status !== lastStatus) {
        on_status_change?.(current.status, current.toJSON());
        lastStatus = current.status;
      }

      // Check timeout before sleeping
      checkTimeout();

      // Wait for interval (interruptible by abort signal)
      await sleep(interval_ms, signal);

      // Check timeout after sleep, before making network call
      checkTimeout();

      // Refresh status (passes signal to HTTP request)
      current = await current.refresh(signal);
    }

    // Notify on final status change
    if (current.status !== lastStatus) {
      on_status_change?.(current.status, current.toJSON());
    }

    return current;
  }
}

/**
 * A translation job.
 *
 * Mirrors {@link SonioxTranscription}, with an additional translation mode and
 * helpers that reshape the completed transcript into a {@link SonioxTranslation}.
 */
export class SonioxTranslationJob extends SonioxTranscription implements ISonioxTranslationJob {
  /**
   * Pre-fetched translation result. Only available when using `translate()`
   * with `wait: true`, `fetch_translation !== false`, and the job completed
   * successfully.
   */
  readonly translation: SonioxTranslation | null | undefined;

  constructor(
    data: SonioxTranscriptionData,
    http: HttpClient,
    private readonly _mode: TranslateFromTranscriptMode,
    transcript?: SonioxTranscript | null,
    translation?: SonioxTranslation | null
  ) {
    super(data, http, transcript);
    this.translation = translation;
  }

  /**
   * Retrieves and reshapes the completed transcript into a structured
   * translation result.
   *
   * Returns cached translation if available. Use `force: true` to bypass the
   * cached translation and fetch a fresh transcript from the API.
   */
  async getTranslation(options?: { force?: boolean; signal?: AbortSignal }): Promise<SonioxTranslation | null> {
    const { force, signal } = options ?? {};

    if (!force && this.translation !== undefined) {
      return this.translation;
    }

    const transcript = await this.getTranscript({
      ...(force !== undefined && { force }),
      ...(signal !== undefined && { signal }),
    });
    if (!transcript) {
      return null;
    }

    return translateFromTranscript(transcript, this._mode);
  }

  /**
   * Alias for {@link SonioxTranslationJob.getTranslation}.
   */
  async fetchTranslation(options?: { force?: boolean; signal?: AbortSignal }): Promise<SonioxTranslation | null> {
    return this.getTranslation(options);
  }

  /**
   * Re-fetches this translation job to get the latest status.
   */
  override async refresh(signal?: AbortSignal): Promise<SonioxTranslationJob> {
    const response = await this._http.request<SonioxTranscriptionData>({
      method: 'GET',
      path: `/v1/transcriptions/${this.id}`,
      ...(signal && { signal }),
    });
    return new SonioxTranslationJob(response.data, this._http, this._mode);
  }

  /**
   * Waits for the translation job to complete or fail.
   */
  override async wait(options: WaitOptions = {}): Promise<SonioxTranslationJob> {
    const completed = await super.wait(options);
    if (completed instanceof SonioxTranslationJob) {
      return completed;
    }
    return new SonioxTranslationJob(completed.toJSON(), this._http, this._mode);
  }
}

/**
 * Result set for transcription listing.
 */
export class TranscriptionListResult implements AsyncIterable<SonioxTranscription> {
  /**
   * Transcriptions from the first page of results.
   */
  readonly transcriptions: SonioxTranscription[];

  /**
   * Pagination cursor for the next page. Null if no more pages.
   */
  readonly next_page_cursor: string | null;

  constructor(
    initialResponse: ListTranscriptionsResponse<SonioxTranscriptionData>,
    private readonly _http: HttpClient,
    private readonly _options: ListTranscriptionsOptions,
    private readonly _signal?: AbortSignal
  ) {
    this.transcriptions = initialResponse.transcriptions.map((data) => new SonioxTranscription(data, _http));
    this.next_page_cursor = nextCursor(initialResponse);
  }

  /**
   * Returns the raw data for this list result
   */
  toJSON(): ListTranscriptionsResponse<SonioxTranscriptionData> {
    return {
      transcriptions: this.transcriptions.map((t) => t.toJSON()),
      next_page_cursor: this.next_page_cursor,
    };
  }

  /**
   * Returns true if there are more pages of results beyond the first page.
   */
  isPaged(): boolean {
    return this.next_page_cursor !== null;
  }

  /**
   * Async iterator that automatically fetches all pages.
   * Use with `for await...of` to iterate through all transcriptions.
   */
  async *[Symbol.asyncIterator](): AsyncIterator<SonioxTranscription> {
    // Yield transcriptions from the first page
    for (const transcription of this.transcriptions) {
      yield transcription;
    }

    // Fetch and yield subsequent pages
    let cursor = this.next_page_cursor;
    while (cursor !== null) {
      const response = await this._http.request<ListTranscriptionsResponse<SonioxTranscriptionData>>({
        method: 'GET',
        path: '/v1/transcriptions',
        query: {
          limit: this._options.limit,
          cursor,
        },
        ...(this._signal && { signal: this._signal }),
      });

      for (const data of response.data.transcriptions) {
        yield new SonioxTranscription(data, this._http);
      }

      cursor = nextCursor(response.data);
    }
  }
}

export class SonioxSttApi {
  constructor(
    private http: HttpClient,
    private filesApi: SonioxFilesAPI
  ) {}

  /**
   * Creates a new transcription from audio_url or file_id
   *
   * @param options - Transcription options including model and audio source.
   * @returns The created transcription.
   * @throws {@link SonioxHttpError} On API errors.
   *
   * @example
   * ```typescript
   * // Transcribe from URL
   * const transcription = await client.stt.create({
   *     model: 'stt-async-v6',
   *     audio_url: 'https://soniox.com/media/examples/coffee_shop.mp3',
   * });
   *
   * // Transcribe from uploaded file
   * const file = await client.files.upload(buffer);
   * const transcription = await client.stt.create({
   *     model: 'stt-async-v6',
   *     file_id: file.id,
   * });
   *
   * // With speaker diarization
   * const transcription = await client.stt.create({
   *     model: 'stt-async-v6',
   *     audio_url: 'https://soniox.com/media/examples/coffee_shop.mp3',
   *     enable_speaker_diarization: true,
   * });
   * ```
   */
  async create(options: CreateTranscriptionOptions, signal?: AbortSignal): Promise<SonioxTranscription> {
    // Validate client_reference_id length
    if (options.client_reference_id !== undefined && options.client_reference_id.length > 256) {
      throw new Error(
        `client_reference_id exceeds maximum length of 256 characters (got ${options.client_reference_id.length})`
      );
    }

    const response = await this.http.request<SonioxTranscriptionData>({
      method: 'POST',
      path: '/v1/transcriptions',
      body: options,
      ...(signal && { signal }),
    });

    return new SonioxTranscription(response.data, this.http);
  }

  /**
   * Retrieves list of transcriptions
   *
   * The returned result is async iterable - use `for await...of` to iterate through all pages
   *
   * @param options - Optional pagination and filter parameters.
   * @returns TranscriptionListResult with async iteration support.
   * @throws {@link SonioxHttpError} On API errors.
   *
   * @example
   * ```typescript
   * const result = await client.stt.list();
   *
   * // Automatic paging - iterates through ALL transcriptions across all pages
   * for await (const transcription of result) {
   *     console.log(transcription.id, transcription.status);
   * }
   *
   * // Or access just the first page
   * for (const transcription of result.transcriptions) {
   *     console.log(transcription.id);
   * }
   *
   * // Check if there are more pages
   * if (result.isPaged()) {
   *     console.log('More pages available');
   * }
   * ```
   */
  async list(options: ListTranscriptionsOptions = {}, signal?: AbortSignal): Promise<TranscriptionListResult> {
    const response = await this.http.request<ListTranscriptionsResponse<SonioxTranscriptionData>>({
      method: 'GET',
      path: '/v1/transcriptions',
      query: {
        limit: options.limit,
        cursor: options.cursor,
      },
      ...(signal && { signal }),
    });

    return new TranscriptionListResult(response.data, this.http, options, signal);
  }

  /**
   * Returns the total number of transcriptions, split by request scope.
   *
   * @param signal - Optional AbortSignal for request cancellation.
   * @returns Total transcription counts for Playground, Public API, and all scopes.
   * @throws {@link SonioxHttpError} On API errors.
   *
   * @example
   * ```typescript
   * const counts = await client.stt.count();
   * console.log(counts.total);
   * ```
   */
  async count(signal?: AbortSignal): Promise<TranscriptionsCountResponse> {
    const response = await this.http.request<TranscriptionsCountResponse>({
      method: 'GET',
      path: '/v1/transcriptions/count',
      ...(signal && { signal }),
    });

    return response.data;
  }

  /**
   * Retrieves a transcription by ID
   *
   * @param id - The UUID of the transcription or a SonioxTranscription instance.
   * @returns The transcription, or null if not found.
   * @throws {@link SonioxHttpError} On API errors (except 404).
   *
   * @example
   * ```typescript
   * const transcription = await client.stt.get('550e8400-e29b-41d4-a716-446655440000');
   * if (transcription) {
   *     console.log(transcription.status, transcription.model);
   * }
   * ```
   */
  async get(id: TranscriptionIdentifier, signal?: AbortSignal): Promise<SonioxTranscription | null> {
    const transcription_id = getTranscriptionId(id);
    try {
      const response = await this.http.request<SonioxTranscriptionData>({
        method: 'GET',
        path: `/v1/transcriptions/${transcription_id}`,
        ...(signal && { signal }),
      });
      return new SonioxTranscription(response.data, this.http);
    } catch (error) {
      if (isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Permanently deletes a transcription.
   * This operation is idempotent - succeeds even if the transcription doesn't exist.
   *
   * @param id - The UUID of the transcription or a SonioxTranscription instance
   * @throws {@link SonioxHttpError} On API errors (except 404)
   *
   * @example
   * ```typescript
   * // Delete by ID
   * await client.stt.delete('550e8400-e29b-41d4-a716-446655440000');
   *
   * // Or delete a transcription instance
   * const transcription = await client.stt.get('550e8400-e29b-41d4-a716-446655440000');
   * if (transcription) {
   *     await client.stt.delete(transcription);
   * }
   * ```
   */
  async delete(id: TranscriptionIdentifier, signal?: AbortSignal): Promise<void> {
    const transcription_id = getTranscriptionId(id);
    try {
      await this.http.request<null>({
        method: 'DELETE',
        path: `/v1/transcriptions/${transcription_id}`,
        ...(signal && { signal }),
      });
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
    }
  }

  /**
   * Permanently deletes a transcription and its associated file (if any).
   * This operation is idempotent - succeeds even if resources don't exist.
   *
   * @param id - The UUID of the transcription or a SonioxTranscription instance
   * @throws {@link SonioxHttpError} On API errors (except 404)
   *
   * @example
   * ```typescript
   * // Clean up both transcription and uploaded file
   * const transcription = await client.stt.transcribe({
   *     model: 'stt-async-v6',
   *     file: buffer,
   *     wait: true,
   * });
   * // ... use transcription ...
   * await client.stt.destroy(transcription); // Deletes both
   *
   * // Or by ID
   * await client.stt.destroy('550e8400-e29b-41d4-a716-446655440000');
   * ```
   */
  async destroy(id: TranscriptionIdentifier): Promise<void> {
    // Get the full transcription to access file_id
    const transcription = await this.get(id);

    // If transcription doesn't exist, nothing to do
    if (!transcription) {
      return;
    }

    // Delete transcription first
    await this.delete(transcription);

    // Delete the associated file if present (ignore 404)
    if (transcription.file_id) {
      try {
        await this.filesApi.delete(transcription.file_id);
      } catch (error) {
        if (!isNotFoundError(error)) {
          throw error;
        }
      }
    }
  }

  /**
   * Retrieves the full transcript text and tokens for a completed transcription.
   * Only available for successfully completed transcriptions.
   *
   * @param id - The UUID of the transcription or a SonioxTranscription instance
   * @returns The transcript with text and detailed tokens, or null if not found
   * @throws {@link SonioxHttpError} On API errors (except 404)
   *
   * @example
   * ```typescript
   * const transcript = await client.stt.getTranscript('550e8400-e29b-41d4-a716-446655440000');
   * if (transcript) {
   *     console.log(transcript.text);
   *     for (const token of transcript.tokens) {
   *         console.log(token.text, token.start_ms, token.end_ms, token.confidence);
   *     }
   * }
   * ```
   */
  async getTranscript(id: TranscriptionIdentifier, signal?: AbortSignal): Promise<SonioxTranscript | null> {
    const transcription_id = getTranscriptionId(id);
    try {
      const response = await this.http.request<TranscriptResponse>({
        method: 'GET',
        path: `/v1/transcriptions/${transcription_id}/transcript`,
        ...(signal && { signal }),
      });
      return new SonioxTranscript(response.data);
    } catch (error) {
      if (isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Waits for a transcription to complete
   *
   * @param id - The UUID of the transcription or a SonioxTranscription instance.
   * @param options - Wait options including polling interval, timeout, and callbacks.
   * @returns The completed or errored transcription.
   * @throws `Error` If the wait times out or is aborted.
   * @throws {@link SonioxHttpError} On API errors.
   *
   * @example
   * ```typescript
   * const completed = await client.stt.wait('550e8400-e29b-41d4-a716-446655440000');
   *
   * // With progress callback
   * const completed = await client.stt.wait('id', {
   *     interval_ms: 2000,
   *     on_status_change: (status) => console.log(`Status: ${status}`),
   * });
   * ```
   */
  async wait(id: TranscriptionIdentifier, options?: WaitOptions): Promise<SonioxTranscription> {
    const transcription = await this.get(id, options?.signal);
    if (!transcription) {
      throw new Error(`Transcription not found: ${getTranscriptionId(id)}`);
    }
    return transcription.wait(options);
  }

  /**
   * Wrapper to transcribe from a URL.
   *
   * @param audio_url - Publicly accessible audio URL
   * @param options - Transcription options (excluding audio_url)
   * @returns The transcription (completed if wait=true, otherwise in queued/processing state).
   */
  async transcribeFromUrl(audio_url: string, options: TranscribeFromUrlOptions): Promise<SonioxTranscription> {
    return this.transcribe({ ...options, audio_url });
  }

  /**
   * Wrapper to transcribe from an uploaded file ID.
   *
   * @param file_id - ID of a previously uploaded file
   * @param options - Transcription options (excluding file_id)
   * @returns The transcription (completed if wait=true, otherwise in queued/processing state).
   */
  async transcribeFromFileId(file_id: string, options: TranscribeFromFileIdOptions): Promise<SonioxTranscription> {
    return this.transcribe({ ...options, file_id });
  }

  /**
   * Wrapper to transcribe from raw file data.
   *
   * @param file - Buffer, Uint8Array, Blob, or ReadableStream
   * @param options - Transcription options (excluding file)
   * @returns The transcription (completed if wait=true, otherwise in queued/processing state).
   */
  async transcribeFromFile(file: UploadFileInput, options: TranscribeFromFileOptions): Promise<SonioxTranscription> {
    return this.transcribe({ ...options, file });
  }

  /**
   * Unified transcribe method - supports direct file upload
   *
   * When `file` is provided, uploads it first then creates a transcription
   * When `wait: true`, waits for completion before returning
   * When `cleanup` is specified (requires `wait: true`), cleans up resources after completion or on error/timeout
   *
   * @param options - Transcribe options including model, audio source, and wait settings.
   * @returns The transcription (completed if wait=true, otherwise in queued/processing state).
   * @throws {@link SonioxHttpError} On API errors.
   * @throws `Error` On validation errors or wait timeout.
   *
   * @example
   * ```typescript
   * // Transcribe from URL and wait for completion
   * const result = await client.stt.transcribe({
   *     model: 'stt-async-v6',
   *     audio_url: 'https://soniox.com/media/examples/coffee_shop.mp3',
   *     wait: true,
   * });
   *
   * // Upload file and transcribe in one call
   * const result = await client.stt.transcribe({
   *     model: 'stt-async-v6',
   *     file: buffer,  // or Blob, ReadableStream
   *     filename: 'meeting.mp3',
   *     enable_speaker_diarization: true,
   *     wait: true,
   * });
   *
   * // With wait progress callback
   * const result = await client.stt.transcribe({
   *     model: 'stt-async-v6',
   *     file: buffer,
   *     wait: true,
   *     wait_options: {
   *         interval_ms: 2000,
   *         on_status_change: (status) => console.log(`Status: ${status}`),
   *     },
   * });
   *
   * // Auto-cleanup uploaded file after transcription
   * const result = await client.stt.transcribe({
   *     model: 'stt-async-v6',
   *     file: buffer,
   *     wait: true,
   *     cleanup: ['file'], // Deletes uploaded file, keeps transcription record
   * });
   *
   * // Auto-cleanup everything after transcription
   * const result = await client.stt.transcribe({
   *     model: 'stt-async-v6',
   *     file: buffer,
   *     wait: true,
   *     cleanup: ['file', 'transcription'], // Deletes both file and transcription record
   * });
   * ```
   */
  async transcribe(options: TranscribeOptions): Promise<SonioxTranscription> {
    // Validate that exactly one audio source is provided
    const sourceCount = [
      options.file !== undefined,
      options.file_id !== undefined,
      options.audio_url !== undefined,
    ].filter(Boolean).length;

    if (sourceCount === 0) {
      throw new Error('One of file, file_id, or audio_url must be provided');
    }
    if (sourceCount > 1) {
      throw new Error('Only one of file, file_id, or audio_url can be provided');
    }

    // Validate audio_url format if provided
    if (options.audio_url !== undefined) {
      const urlPattern = /^https?:\/\/[^\s]+$/;
      if (!urlPattern.test(options.audio_url)) {
        throw new Error('audio_url must be a valid HTTP or HTTPS URL');
      }
    }

    // Validate webhook auth header - both must be provided together or neither
    const hasHeaderName = options.webhook_auth_header_name !== undefined;
    const hasHeaderValue = options.webhook_auth_header_value !== undefined;
    if (hasHeaderName !== hasHeaderValue) {
      throw new Error('webhook_auth_header_name and webhook_auth_header_value must be provided together');
    }

    // Validate client_reference_id length
    if (options.client_reference_id !== undefined && options.client_reference_id.length > 256) {
      throw new Error(
        `client_reference_id exceeds maximum length of 256 characters (got ${options.client_reference_id.length})`
      );
    }

    // Validate cleanup - only allowed when wait=true
    if (options.cleanup?.length && !options.wait) {
      throw new Error('cleanup can only be used when wait=true');
    }

    // Create combined signal from timeout_ms and signal options
    const { signal: combinedSignal, cleanup: cleanupSignal } = createTimeoutSignal(options.timeout_ms, options.signal);

    // Track created resources for cleanup on error
    let fileIdToCleanup: string | undefined;
    let transcriptionId: string | undefined;

    // Helper to perform cleanup (ignores errors to avoid masking original error)
    const performCleanup = async (finalFileId?: string | null) => {
      if (!options.cleanup?.length) return;

      // Use the file_id from the completed transcription if available, otherwise use tracked id
      const fileId = finalFileId ?? fileIdToCleanup;

      // Delete file if requested and we have one
      if (options.cleanup.includes('file') && fileId) {
        try {
          await this.filesApi.delete(fileId);
        } catch {
          // Ignore cleanup errors
        }
      }

      // Delete transcription if requested and we have one
      if (options.cleanup.includes('transcription') && transcriptionId) {
        try {
          await this.delete(transcriptionId);
        } catch {
          // Ignore cleanup errors
        }
      }
    };

    try {
      let file_id = options.file_id;

      // If file data provided, upload first
      if (options.file) {
        const uploaded = await this.filesApi.upload(options.file, {
          filename: options.filename,
          client_reference_id: options.client_reference_id,
          signal: combinedSignal,
        });
        file_id = uploaded.id;
        fileIdToCleanup = uploaded.id;
      } else if (options.file_id) {
        // Track provided file_id for cleanup on error
        fileIdToCleanup = options.file_id;
      }

      // Process webhook_url with optional webhook_query
      let webhook_url = options.webhook_url;
      if (webhook_url && options.webhook_query) {
        const url = new URL(webhook_url);
        const params =
          options.webhook_query instanceof URLSearchParams
            ? options.webhook_query
            : typeof options.webhook_query === 'string'
              ? new URLSearchParams(options.webhook_query)
              : new URLSearchParams(options.webhook_query);

        params.forEach((value, key) => {
          url.searchParams.append(key, value);
        });
        webhook_url = url.toString();
      }

      // Build create options (exclude file-upload specific fields)
      const createOptions: CreateTranscriptionOptions = {
        model: options.model,
        audio_url: options.audio_url,
        file_id,
        language_hints: options.language_hints,
        language_hints_strict: options.language_hints_strict,
        enable_language_identification: options.enable_language_identification,
        enable_speaker_diarization: options.enable_speaker_diarization,
        context: options.context,
        translation: options.translation,
        webhook_url,
        webhook_auth_header_name: options.webhook_auth_header_name,
        webhook_auth_header_value: options.webhook_auth_header_value,
        client_reference_id: options.client_reference_id,
      };

      // Create transcription
      const transcription = await this.create(createOptions, combinedSignal);
      transcriptionId = transcription.id;

      // Track file_id from transcription response for cleanup on error
      // This handles cases where audio_url creates an associated file
      if (transcription.file_id) {
        fileIdToCleanup = transcription.file_id;
      }

      // Wait if requested (defaults to false)
      if (options.wait) {
        // Merge the combined signal with any existing wait_options.signal
        const waitOptions: WaitOptions = {
          ...options.wait_options,
        };
        if (combinedSignal && waitOptions.signal) {
          // Both signals exist — combine so either can cancel the wait
          const controller = new AbortController();
          const onAbort = () => controller.abort();
          combinedSignal.addEventListener('abort', onAbort, { once: true });
          waitOptions.signal.addEventListener('abort', onAbort, { once: true });
          if (combinedSignal.aborted || waitOptions.signal.aborted) controller.abort();
          waitOptions.signal = controller.signal;
        } else if (combinedSignal) {
          waitOptions.signal = combinedSignal;
        }
        const completed = await transcription.wait(waitOptions);

        const shouldFetchTranscript = options.fetch_transcript !== false;

        // Fetch transcript if transcription completed successfully and opted in
        let transcript: SonioxTranscript | null | undefined;
        if (completed.status === 'completed') {
          if (shouldFetchTranscript) {
            transcript = await completed.getTranscript(combinedSignal ? { signal: combinedSignal } : undefined);
          }
        } else {
          transcript = null;
        }

        // Create a new transcription instance with the transcript attached
        const result = new SonioxTranscription(completed.toJSON(), this.http, transcript);

        // Perform cleanup after fetching transcript
        await performCleanup(completed.file_id);

        return result;
      }

      return transcription;
    } catch (error) {
      if (options.wait) {
        await performCleanup();
      }

      throw error;
    } finally {
      cleanupSignal();
    }
  }

  /**
   * Starts a translation job.
   *
   * Sugar around {@link SonioxSttApi.transcribe}: configures translation from
   * the supplied {@link TranslateMode} (`{ to }`, `{ to, from }`, or
   * `{ between }`) and returns a {@link SonioxTranslationJob}. With
   * `wait: true`, waits for completion before returning, mirroring
   * {@link SonioxSttApi.transcribe}.
   *
   * Method-owned fields (cannot be set by the caller):
   * - `translation` — derived from `to` / `between`.
   * - `language_hints` + `language_hints_strict: true` — derived from
   *   `from` / `between`.
   * - `enable_language_identification: true` — always. The reshape step
   *   relies on every token carrying a `language` field to group originals
   *   with their translations.
   * - `fetch_transcript` — derived from `fetch_translation` when `wait=true`.
   *
   * @param options - Mode, audio source, and pass-through options.
   * @returns The translation job.
   * @throws {@link SonioxHttpError} On API errors.
   * @throws `Error` On validation errors or wait timeout.
   *
   * @example
   * ```typescript
   * // One-way: detect any source language, translate to Spanish.
   * const job = await client.stt.translate({
   *     audio_url: 'https://soniox.com/media/examples/coffee_shop.mp3',
   *     to: 'es',
   * });
   *
   * const completed = await job.wait();
   * const result = await completed.getTranslation();
   * console.log(result?.translation_text);
   *
   * // One-way with explicit source language.
   * const explicitJob = await client.stt.translate({
   *     file: buffer,
   *     filename: 'meeting.mp3',
   *     from: 'en',
   *     to: 'es',
   *     wait: true,
   * });
   * console.log(explicitJob.translation?.translation_text);
   *
   * // Two-way: bidirectional translation between two languages.
   * const twoWayJob = await client.stt.translate({
   *     audio_url: 'https://soniox.com/media/examples/coffee_shop.mp3',
   *     between: ['en', 'es'],
   *     enable_speaker_diarization: true,
   *     wait: true,
   * });
   * for (const seg of twoWayJob.translation?.segments ?? []) {
   *     console.log(`[${seg.from}] ${seg.original_text}`);
   *     if (seg.translation_text) {
   *         console.log(`  → [${seg.to}] ${seg.translation_text}`);
   *     }
   * }
   * ```
   */
  async translate(options: TranslateOptions): Promise<SonioxTranslationJob> {
    const { translation, language_hints, mode } = resolveTranslateMode(options);

    const transcribeOptions = buildTranscribeOptionsFromTranslate(options, translation, language_hints);
    const transcription = await this.transcribe(transcribeOptions);
    const job = new SonioxTranslationJob(transcription.toJSON(), this.http, mode, transcription.transcript);

    if (!options.wait) {
      return job;
    }

    if (job.status === 'completed' && options.fetch_translation !== false) {
      const translationResult = await job.getTranslation();
      return new SonioxTranslationJob(job.toJSON(), this.http, mode, job.transcript, translationResult);
    }

    return new SonioxTranslationJob(
      job.toJSON(),
      this.http,
      mode,
      job.transcript,
      job.status === 'error' ? null : undefined
    );
  }

  /**
   * Permanently deletes all transcriptions.
   * Iterates through all pages of transcriptions and deletes each one.
   *
   * @param options - Optional signal.
   * @throws {@link SonioxHttpError} On API errors.
   * @throws `Error` If the operation is aborted via signal.
   *
   * @example
   * ```typescript
   * // Delete all transcriptions
   * await client.stt.delete_all();
   * console.log(`Deleted all transcriptions.`);
   *
   * // With cancellation
   * const controller = new AbortController();
   * await client.stt.delete_all({ signal: controller.signal });
   * ```
   */
  async delete_all(options: DeleteAllTranscriptionsOptions = {}): Promise<void> {
    const { signal } = options;
    const result = await this.list({}, signal);

    for await (const transcription of result) {
      signal?.throwIfAborted();
      await this.delete(transcription, signal);
    }
  }

  /**
   * Permanently deletes all transcriptions and their associated files.
   * Iterates through all pages of transcriptions and calls {@link destroy}
   * on each one, removing both the transcription and its uploaded file.
   *
   * @param options - Optional signal and progress callback.
   * @returns The number of transcriptions destroyed.
   * @throws {@link SonioxHttpError} On API errors.
   * @throws `Error` If the operation is aborted via signal.
   *
   * @example
   * ```typescript
   * // Destroy all transcriptions and their files
   * await client.stt.destroy_all();
   * console.log(`Destroyed all transcriptions and their files.`);
   *
   * // With cancellation
   * const controller = new AbortController();
   * await client.stt.destroy_all({ signal: controller.signal });
   * ```
   */
  async destroy_all(options: DeleteAllTranscriptionsOptions = {}): Promise<void> {
    const { signal } = options;
    const result = await this.list({}, signal);

    for await (const transcription of result) {
      signal?.throwIfAborted();
      await this.destroy(transcription);
    }
  }
}

const DEFAULT_TRANSLATE_MODEL = 'stt-async-v6';

type ResolvedTranslateMode = {
  translation: TranslationConfig;
  language_hints: string[] | undefined;
  mode: TranslateFromTranscriptMode;
};

/**
 * Resolve the caller-supplied {@link TranslateMode} into the underlying
 * `translation` config plus optional `language_hints`, and the reshape mode
 * descriptor passed to {@link translateFromTranscript}.
 *
 * The discriminated input type already enforces "exactly one of `to` /
 * `between`" at compile time. The runtime checks here are a defensive
 * backup for callers that bypass typings.
 */
function resolveTranslateMode(options: TranslateOptions): ResolvedTranslateMode {
  const between = (options as { between?: [string, string] }).between;
  const to = (options as { to?: string }).to;
  const from = (options as { from?: string }).from;

  if (between !== undefined) {
    if (to !== undefined) {
      throw new Error('translate: cannot specify both "to" and "between"');
    }
    if (from !== undefined) {
      throw new Error('translate: cannot specify "from" together with "between"');
    }
    if (!Array.isArray(between) || between.length !== 2) {
      throw new Error('translate: "between" must be a [language_a, language_b] tuple');
    }
    const [language_a, language_b] = between;
    if (!language_a || !language_b) {
      throw new Error('translate: "between" languages must be non-empty strings');
    }
    return {
      translation: { type: 'two_way', language_a, language_b },
      language_hints: [language_a, language_b],
      mode: { type: 'two_way', language_a, language_b },
    };
  }

  if (to !== undefined) {
    if (!to) {
      throw new Error('translate: "to" must be a non-empty string');
    }
    if (from !== undefined && !from) {
      throw new Error('translate: "from" must be a non-empty string when provided');
    }
    return {
      translation: { type: 'one_way', target_language: to },
      language_hints: from !== undefined ? [from] : undefined,
      mode: from !== undefined ? { type: 'one_way', to, from } : { type: 'one_way', to },
    };
  }

  throw new Error('translate: requires either "to" or "between"');
}

/**
 * Build the {@link TranscribeOptions} payload for `translate()` by stripping
 * the mode-only fields (`to` / `from` / `between`), applying the model
 * default, and pinning method-owned fields (`translation`, `language_hints`,
 * `language_hints_strict`, `enable_language_identification`).
 *
 * `enable_language_identification` is forced to `true` because the reshape
 * step depends on language-tagged transcript tokens.
 */
function buildTranscribeOptionsFromTranslate(
  options: TranslateOptions,
  translation: TranslationConfig,
  language_hints: string[] | undefined
): TranscribeOptions {
  // Drop translate-only mode fields (and `model`, which is re-applied with a
  // default below) before forwarding the rest to `transcribe()`.
  const rest: Record<string, unknown> = { ...(options as unknown as Record<string, unknown>) };
  delete rest.to;
  delete rest.from;
  delete rest.between;
  delete rest.model;
  delete rest.fetch_translation;
  delete rest.fetch_transcript;
  delete rest.language_hints;
  delete rest.language_hints_strict;

  const base: TranscribeOptions = {
    ...(rest as TranscribeOptions),
    model: options.model ?? DEFAULT_TRANSLATE_MODEL,
    translation,
    enable_language_identification: true,
    fetch_transcript: options.wait && options.fetch_translation !== false ? true : false,
  };

  if (language_hints !== undefined) {
    base.language_hints = language_hints;
    base.language_hints_strict = true;
  }

  return base;
}
