import { mergeUiTools } from '@soniox/core';

import type { HttpClient } from '../http/client.js';
import { isNotFoundError, isSonioxHttpError } from '../http/errors.js';
import type {
  CreateInteractionGrantPayload,
  CreateInteractionPayload,
  CreateInteractionResponse,
  DeleteInteractionOptions,
  GetInteractionModelsResponse,
  GetInteractionTranscriptOptions,
  GetInteractionTranscriptResponse,
  InteractionAppState,
  InteractionClientGrant,
  InteractionIdentifier,
  InteractionModel,
  InteractionRequestOptions,
  InteractionTranscriptItem,
  ListInteractionsOptions,
  ListInteractionsResponse,
  ResumeInteractionGrantOptions,
  ResumeInteractionOptions,
  ResumeInteractionPayload,
  SonioxInteractionData,
} from '../types/public/index.js';

import { nextCursor } from './pagination.js';

function getInteractionId(interaction: InteractionIdentifier): string {
  return typeof interaction === 'string' ? interaction : interaction.interaction_id;
}

function interactionPath(interaction: InteractionIdentifier): string {
  return `/v1/interactions/${encodeURIComponent(getInteractionId(interaction))}`;
}

// =============================================================================
// Shared requests, used by both the API and the SonioxInteraction entity
// =============================================================================

/** The first and the longest wait between resume requests while the interaction is still ending. */
const RESUME_RETRY_FIRST_MS = 200;
const RESUME_RETRY_MAX_MS = 1000;

function isStillEnding(error: unknown): boolean {
  return isSonioxHttpError(error) && error.statusCode === 409 && error.errorType === 'interaction_in_progress';
}

function abortReason(signal: AbortSignal | undefined): Error {
  const reason: unknown = signal?.reason;
  return reason instanceof Error ? reason : new Error('The request was aborted');
}

/** Waits `ms` milliseconds. Rejects with the reason of the signal when it aborts. */
function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function resumeInteraction(
  http: HttpClient,
  interaction: InteractionIdentifier,
  payload: ResumeInteractionPayload,
  options: ResumeInteractionOptions
): Promise<CreateInteractionResponse> {
  const { signal, wait_for_end_ms: waitMs = 0 } = options;
  if (typeof waitMs !== 'number' || !Number.isFinite(waitMs) || waitMs < 0) {
    throw new TypeError('`wait_for_end_ms` must be a non-negative number, in milliseconds');
  }
  const deadline = Date.now() + waitMs;
  for (let delay = RESUME_RETRY_FIRST_MS; ; delay = Math.min(delay * 2, RESUME_RETRY_MAX_MS)) {
    try {
      const response = await http.request<CreateInteractionResponse>({
        method: 'POST',
        path: `${interactionPath(interaction)}/resume`,
        body: payload,
        ...(signal && { signal }),
      });
      return response.data;
    } catch (error) {
      const left = deadline - Date.now();
      if (!isStillEnding(error) || left <= 0) throw error;
      await sleep(Math.min(delay, left), signal);
    }
  }
}

async function deleteInteraction(
  http: HttpClient,
  interaction: InteractionIdentifier,
  options: DeleteInteractionOptions
): Promise<void> {
  const { detach_continuations, signal } = options;
  try {
    await http.request<null>({
      method: 'DELETE',
      path: interactionPath(interaction),
      query: { detach_continuations },
      ...(signal && { signal }),
    });
  } catch (error) {
    if (!isNotFoundError(error)) {
      throw error;
    }
  }
}

async function getTranscript(
  http: HttpClient,
  interaction: InteractionIdentifier,
  options: GetInteractionTranscriptOptions
): Promise<InteractionTranscriptResult> {
  const { limit, sort, cursor, signal } = options;
  const path = `${interactionPath(interaction)}/transcript`;
  const response = await http.request<GetInteractionTranscriptResponse>({
    method: 'GET',
    path,
    query: { limit, sort, cursor: cursor ?? undefined },
    ...(signal && { signal }),
  });
  return new InteractionTranscriptResult(response.data, http, path, limit, signal);
}

// =============================================================================
// Grants
// =============================================================================

/**
 * Reduces the response of a create or resume request to the grant that a browser can hold.
 *
 * The grant holds the `interaction_id`, `ws_url`, `temp_api_key` and `expires_at` of the response. The grant also
 * holds the resolved `model` and `max_duration_ms`, if the response has them, `resumed_from`, if the response
 * has a value other than `null`, and the `webrtc_url` and `ice_servers` of an interaction on the `webrtc`
 * transport. The grant holds none of the configuration of the interaction, such as the
 * instructions or the tools.
 *
 * @param response - The response of the create or resume request.
 * @param request - The {@link https://docs.soniox.com/api-reference/interactions/create_interaction#initial_state | initial_state} of the request, if the request had one. The grant holds it, and
 *   the conversation in the browser treats the names in it as sent.
 * @returns The grant.
 */
export function toClientGrant(
  response: CreateInteractionResponse,
  request: { initial_state?: InteractionAppState | null | undefined } = {}
): InteractionClientGrant {
  const { initial_state } = request;
  return {
    interaction_id: response.interaction_id,
    ws_url: response.ws_url,
    temp_api_key: response.temp_api_key,
    expires_at: response.expires_at,
    ...(response.model !== undefined && { model: response.model }),
    ...(response.max_duration_ms !== undefined && { max_duration_ms: response.max_duration_ms }),
    ...(initial_state !== undefined && { initial_state }),
    ...(response.resumed_from != null && { resumed_from: response.resumed_from }),
    ...(response.webrtc_url != null && { webrtc_url: response.webrtc_url }),
    ...(response.ice_servers != null && { ice_servers: response.ice_servers }),
  };
}

/**
 * Returns the payload with the audio formats that the browser helpers record and play, for each direction that the
 * payload leaves without a format.
 *
 * If the payload leaves out `input_audio_format`, the function sets `pcm_s16le` at 16000 Hz. If the payload leaves
 * out `output_audio_format`, the function sets `pcm_s16le` at 24000 Hz. Every field that the payload defines wins
 * over these defaults, and the function drops the fields that are `undefined`.
 *
 * With the `webrtc` transport, the server fixes the audio formats, and the function sets none.
 */
function withAudioDefaults(payload: CreateInteractionGrantPayload): CreateInteractionPayload {
  const pinned: Partial<CreateInteractionPayload> = {};
  if (payload.transport === 'webrtc') {
    return Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined)) as CreateInteractionPayload;
  }
  // A sample rate belongs to its format: pin it only along with the default format.
  if (payload.input_audio_format === undefined) {
    pinned.input_audio_format = 'pcm_s16le';
    pinned.input_sample_rate = 16000;
  }
  if (payload.output_audio_format === undefined) {
    pinned.output_audio_format = 'pcm_s16le';
    pinned.output_sample_rate = 24000;
  }
  const defined = Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined));
  return { ...pinned, ...defined } as CreateInteractionPayload;
}

// =============================================================================
// SonioxInteraction
// =============================================================================

// The fields come from the generated InteractionSummary through SonioxInteractionData,
// so a field the API adds reaches the entity, with its documentation.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface SonioxInteraction extends Readonly<SonioxInteractionData> {}

/**
 * One stored interaction, with the fields of {@link SonioxInteractionData}, such as its status, timing and end
 * reason.
 *
 * An interaction is stored for a limited time after it ends, unless the application deletes it earlier.
 *
 * @see {@link https://docs.soniox.com/omnio/limits-and-quotas | Limits and quotas}
 */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SonioxInteraction {
  declare private readonly _http: HttpClient;

  constructor(data: SonioxInteractionData, http: HttpClient) {
    Object.assign(this, data);
    // Not enumerable, so the own enumerable properties are the data alone.
    Object.defineProperty(this, '_http', { value: http, enumerable: false });
  }

  /** Returns the data of the interaction, without the HTTP client. `JSON.stringify()` calls this method. */
  toJSON(): SonioxInteractionData {
    return { ...this };
  }

  /**
   * Creates a new interaction that continues this interaction, as {@link SonioxInteractionsAPI.resume} describes.
   */
  resume(
    payload: ResumeInteractionPayload = {},
    options: ResumeInteractionOptions = {}
  ): Promise<CreateInteractionResponse> {
    return resumeInteraction(this._http, this, payload, options);
  }

  /** Reads the transcript of this interaction, as {@link SonioxInteractionsAPI.getTranscript} describes. */
  getTranscript(options: GetInteractionTranscriptOptions = {}): Promise<InteractionTranscriptResult> {
    return getTranscript(this._http, this, options);
  }

  /** Permanently deletes this interaction, as {@link SonioxInteractionsAPI.delete} describes. */
  delete(options: DeleteInteractionOptions = {}): Promise<void> {
    return deleteInteraction(this._http, this, options);
  }
}

// =============================================================================
// Paged results
// =============================================================================

/**
 * The result of a request that lists interactions.
 *
 * The result holds the first page, and is an async iterable. A `for await` loop over the result yields the
 * interactions of the first page, and then requests the next pages, with the same `limit` and signal, until the
 * last page. If the request for a page fails, the loop throws the error of the request.
 */
export class InteractionListResult implements AsyncIterable<SonioxInteraction> {
  /** The interactions of the first page, newest first. */
  readonly interactions: SonioxInteraction[];

  /** The cursor of the next page, or `null` if the first page is the last page. */
  readonly next_page_cursor: string | null;

  constructor(
    initialResponse: ListInteractionsResponse,
    private readonly _http: HttpClient,
    private readonly _limit: number | undefined,
    private readonly _signal: AbortSignal | undefined = undefined
  ) {
    this.interactions = initialResponse.interactions.map((data) => new SonioxInteraction(data, _http));
    this.next_page_cursor = nextCursor(initialResponse);
  }

  /** Returns the data of the first page. */
  toJSON(): ListInteractionsResponse {
    return {
      interactions: this.interactions.map((i) => i.toJSON()),
      next_page_cursor: this.next_page_cursor,
    };
  }

  /** Returns `true` if there are pages after the first page. */
  isPaged(): boolean {
    return this.next_page_cursor !== null;
  }

  /** Iterates over every interaction, and requests each next page when the iteration reaches it. */
  async *[Symbol.asyncIterator](): AsyncIterator<SonioxInteraction> {
    yield* this.interactions;

    let cursor = this.next_page_cursor;
    while (cursor !== null) {
      const response = await this._http.request<ListInteractionsResponse>({
        method: 'GET',
        path: '/v1/interactions',
        query: { limit: this._limit, cursor },
        ...(this._signal && { signal: this._signal }),
      });
      for (const data of response.data.interactions) {
        yield new SonioxInteraction(data, this._http);
      }
      cursor = nextCursor(response.data);
    }
  }
}

/**
 * The result of a request that reads the transcript of an interaction.
 *
 * The result holds the first page, and is an async iterable. A `for await` loop over the result yields the items of
 * the first page, and then requests the next pages, with the same `limit` and signal, until the last page. The next
 * pages keep the sort order of the first request. If the request for a page fails, the loop throws the error of the
 * request.
 */
export class InteractionTranscriptResult implements AsyncIterable<InteractionTranscriptItem> {
  /** The transcript items of the first page. */
  readonly transcript: InteractionTranscriptItem[];

  /** The cursor of the next page, or `null` if the first page is the last page. */
  readonly next_page_cursor: string | null;

  constructor(
    initialResponse: GetInteractionTranscriptResponse,
    private readonly _http: HttpClient,
    private readonly _path: string,
    private readonly _limit: number | undefined,
    private readonly _signal: AbortSignal | undefined = undefined
  ) {
    this.transcript = initialResponse.transcript;
    this.next_page_cursor = nextCursor(initialResponse);
  }

  /** Returns the data of the first page. */
  toJSON(): GetInteractionTranscriptResponse {
    return {
      transcript: this.transcript,
      next_page_cursor: this.next_page_cursor,
    };
  }

  /** Returns `true` if there are pages after the first page. */
  isPaged(): boolean {
    return this.next_page_cursor !== null;
  }

  /** Iterates over every transcript item, and requests each next page when the iteration reaches it. */
  async *[Symbol.asyncIterator](): AsyncIterator<InteractionTranscriptItem> {
    yield* this.transcript;

    let cursor = this.next_page_cursor;
    while (cursor !== null) {
      // The cursor keeps the sort order the first page was requested in.
      const response = await this._http.request<GetInteractionTranscriptResponse>({
        method: 'GET',
        path: this._path,
        query: { limit: this._limit, cursor },
        ...(this._signal && { signal: this._signal }),
      });
      yield* response.data.transcript;
      cursor = nextCursor(response.data);
    }
  }
}

// =============================================================================
// SonioxInteractionsAPI
// =============================================================================

/**
 * The REST API for interactions, the voice conversations with Omnio.
 *
 * The application reaches the API through the `interactions` property of a `SonioxNodeClient`. Every request needs
 * the project API key, so the backend must make the requests. A client, such as a browser, joins an interaction with
 * the `ws_url` and the `temp_api_key` that {@link SonioxInteractionsAPI.create} returns.
 *
 * With the default HTTP client, a method rejects with a {@link SonioxHttpError} if the request fails, unless the
 * method states otherwise. If the API responds with a status other than 2xx, the error has the code `http_error`,
 * and the `errorType` of the error holds the error type of the API. If the request fails without a response, times
 * out or is aborted, or the response is not valid JSON, the error has the code `network_error`, `timeout`,
 * `aborted` or `parse_error`.
 *
 * @see {@link https://docs.soniox.com/omnio/managing-interactions | Managing interactions}
 */
export class SonioxInteractionsAPI {
  constructor(private readonly http: HttpClient) {}

  /**
   * Creates an interaction for a client to connect to.
   *
   * @param payload - The configuration of the interaction, sent as it is.
   * @param options - The options of the request. `signal` aborts the request.
   * @returns The response, with the `ws_url` to open and a single-use `temp_api_key` for the connection. The backend
   *   can pass both to the client, which must connect before `expires_at`.
   * @throws {@link SonioxHttpError} If the request fails. For an error response, `errorType` holds the error type of
   *   the API, for example `model_not_available` or `voice_not_ready`.
   *
   * @example
   * ```typescript
   * const { ws_url, temp_api_key } = await client.interactions.create({
   *   model: 'omnio-v1',
   *   voice: 'Emma',
   *   instructions: 'You answer the phone for Northwind Couriers.',
   * });
   * ```
   * @see {@link https://docs.soniox.com/api-reference/interactions/create_interaction | Create an interaction}
   */
  async create(
    payload: CreateInteractionPayload,
    options: InteractionRequestOptions = {}
  ): Promise<CreateInteractionResponse> {
    const { signal } = options;
    const response = await this.http.request<CreateInteractionResponse>({
      method: 'POST',
      path: '/v1/interactions',
      body: payload,
      ...(signal && { signal }),
    });
    return response.data;
  }

  /**
   * Creates an interaction for a browser client, and returns the grant that the browser can hold.
   *
   * The method sends the request of {@link SonioxInteractionsAPI.create}, with the audio formats that the browser
   * helpers record and play: `pcm_s16le` at 16000 Hz for {@link https://docs.soniox.com/api-reference/interactions/create_interaction#input_audio_format | input_audio_format}, and `pcm_s16le` at
   * 24000 Hz for {@link https://docs.soniox.com/api-reference/interactions/create_interaction#output_audio_format | output_audio_format}. A format that the payload sets wins over the default. The method
   * sets no default `model` or `voice`. The method then reduces the response with {@link toClientGrant}.
   *
   * With {@link https://docs.soniox.com/api-reference/interactions/create_interaction#transport | transport} set to
   * `webrtc`, the server fixes the audio formats, and the method sets none. The grant then also holds the
   * `webrtc_url` and `ice_servers` of the interaction, and a browser conversation connects over WebRTC.
   *
   * @param payload - The configuration of the interaction.
   * @param options - The options of the request. `signal` aborts the request.
   * @returns An {@link InteractionClientGrant} with the connection details and the `initial_state` of the payload.
   * @throws {@link SonioxHttpError} If the request fails, as for {@link SonioxInteractionsAPI.create}.
   *
   * @example
   * ```typescript
   * const grant = await client.interactions.createGrant({
   *   model: 'omnio-v1',
   *   voice: 'Emma',
   *   instructions: 'You answer the phone for Northwind Couriers.',
   * });
   * res.json(grant);
   * ```
   */
  async createGrant(
    payload: CreateInteractionGrantPayload,
    options: InteractionRequestOptions = {}
  ): Promise<InteractionClientGrant> {
    const { ui_tools, allow_ui, ...rest } = payload;
    const body = withAudioDefaults(rest);
    if (ui_tools !== undefined && ui_tools !== null) {
      body.tools = mergeUiTools(ui_tools, {
        tools: body.tools ?? [],
        allow: allow_ui,
        instructions: body.instructions,
      });
    }
    const response = await this.create(body, options);
    return toClientGrant(response, { initial_state: body.initial_state });
  }

  /**
   * Resumes an ended interaction for a browser client, and returns the grant that the browser can hold.
   *
   * The method sends the request of {@link SonioxInteractionsAPI.resume}, and reduces the response with
   * {@link toClientGrant}. The new interaction does not inherit the {@link https://docs.soniox.com/api-reference/interactions/resume_interaction#initial_state | initial_state} of the interaction
   * it resumes. The application should set `initial_state` in the payload, for example to the `initial_state` that
   * the `get_grant` function of a browser conversation receives, unchanged.
   *
   * @param interaction - The interaction to resume, or its id.
   * @param payload - The settings of the new connection.
   * @param options - The options of the request. `signal` aborts the request. `wait_for_end_ms` waits for an
   *   interaction that is still ending, as for {@link SonioxInteractionsAPI.resume}.
   * @returns An {@link InteractionClientGrant} for the new interaction, with the `initial_state` of the payload.
   * @throws {@link SonioxHttpError} If the request fails, as for {@link SonioxInteractionsAPI.resume}.
   */
  async resumeGrant(
    interaction: InteractionIdentifier,
    payload: ResumeInteractionPayload = {},
    options: ResumeInteractionGrantOptions = {}
  ): Promise<InteractionClientGrant> {
    const response = await this.resume(interaction, payload, options);
    return toClientGrant(response, { initial_state: payload.initial_state });
  }

  /**
   * Creates a new interaction that continues an ended interaction.
   *
   * The new interaction keeps the model, instructions, voice, tools, languages and audio formats of the interaction
   * it resumes. The payload can only restate the settings of the new connection.
   *
   * The interaction must have ended, and a client must have connected to it. Right after a client disconnects, the
   * interaction can still be ending. The request then fails with the `errorType` `interaction_in_progress`. With
   * `wait_for_end_ms`, the SDK sends the request again until the interaction has ended, for at most that long.
   *
   * @param interaction - The interaction to resume, or its id.
   * @param payload - The settings of the new connection.
   * @param options - The options of the request. `signal` aborts the request, also between retries.
   *   `wait_for_end_ms` is the longest wait for an interaction that is still ending.
   * @returns The response for the new interaction, as for {@link SonioxInteractionsAPI.create}.
   * @throws {@link SonioxHttpError} If the request fails. For an error response, `errorType` holds the error type of
   *   the API, for example `interaction_not_found` or `interaction_in_progress`.
   * @see {@link https://docs.soniox.com/api-reference/interactions/resume_interaction | Resume an interaction}
   * @see {@link https://docs.soniox.com/omnio/resume | Resuming}
   */
  resume(
    interaction: InteractionIdentifier,
    payload: ResumeInteractionPayload = {},
    options: ResumeInteractionOptions = {}
  ): Promise<CreateInteractionResponse> {
    return resumeInteraction(this.http, interaction, payload, options);
  }

  /**
   * Reads one interaction, including the configuration it ran with.
   *
   * @param interaction - The interaction, or its id.
   * @param options - The options of the request. `signal` aborts the request.
   * @returns The interaction, or `null` if the API responds with the status 404.
   * @throws {@link SonioxHttpError} If the request fails for any reason other than the status 404.
   * @see {@link https://docs.soniox.com/api-reference/interactions/get_interaction | Get an interaction}
   */
  async get(
    interaction: InteractionIdentifier,
    options: InteractionRequestOptions = {}
  ): Promise<SonioxInteraction | null> {
    const { signal } = options;
    try {
      const response = await this.http.request<SonioxInteractionData>({
        method: 'GET',
        path: interactionPath(interaction),
        ...(signal && { signal }),
      });
      return new SonioxInteraction(response.data, this.http);
    } catch (error) {
      if (isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Lists the interactions of the project, newest first.
   *
   * The listed interactions do not hold their configuration. The application can read the configuration of one
   * interaction with {@link SonioxInteractionsAPI.get}.
   *
   * @param options - The page size `limit`, the `cursor` of the page to start from, and a `signal` that aborts the
   *   requests.
   * @returns The first page, which also iterates over the next pages.
   * @throws {@link SonioxHttpError} If the request fails, as described in {@link SonioxInteractionsAPI}.
   *
   * @example
   * ```typescript
   * for await (const interaction of await client.interactions.list()) {
   *   console.log(interaction.interaction_id, interaction.status);
   * }
   * ```
   * @see {@link https://docs.soniox.com/api-reference/interactions/list_interactions | List interactions}
   */
  async list(options: ListInteractionsOptions = {}): Promise<InteractionListResult> {
    const { limit, cursor, signal } = options;
    const response = await this.http.request<ListInteractionsResponse>({
      method: 'GET',
      path: '/v1/interactions',
      query: { limit, cursor: cursor ?? undefined },
      ...(signal && { signal }),
    });
    return new InteractionListResult(response.data, this.http, limit, signal);
  }

  /**
   * Reads the transcript of an interaction.
   *
   * The transcript of a resumed interaction holds only the items of that interaction. The application can follow
   * `resumed_from` to read the transcripts of the earlier interactions.
   *
   * @param interaction - The interaction, or its id.
   * @param options - The page size `limit`, the `sort` order, the `cursor` of the page to start from, and a `signal`
   *   that aborts the requests.
   * @returns The first page, which also iterates over the next pages.
   * @throws {@link SonioxHttpError} If the request fails, as described in {@link SonioxInteractionsAPI}.
   *
   * @example
   * ```typescript
   * const transcript = await client.interactions.getTranscript(id);
   * for await (const item of transcript) {
   *   if (item.type === 'user_input') console.log('user:', item.text);
   * }
   * ```
   * @see {@link https://docs.soniox.com/api-reference/interactions/get_interaction_transcript | Get an interaction transcript}
   */
  getTranscript(
    interaction: InteractionIdentifier,
    options: GetInteractionTranscriptOptions = {}
  ): Promise<InteractionTranscriptResult> {
    return getTranscript(this.http, interaction, options);
  }

  /**
   * Permanently deletes an ended interaction and its transcript.
   *
   * The promise resolves when the API deletes the interaction, and also when the API responds with the status 404.
   *
   * @param interaction - The interaction, or its id.
   * @param options - `detach_continuations`, to delete an interaction that other interactions resumed, and a
   *   `signal` that aborts the request.
   * @throws {@link SonioxHttpError} If the request fails for any reason other than the status 404. For an error
   *   response, `errorType` holds the error type of the API, for example `interaction_in_progress`, or
   *   `interaction_has_continuations` if other interactions resumed the interaction and `detach_continuations` is not
   *   set.
   * @see {@link https://docs.soniox.com/api-reference/interactions/delete_interaction | Delete an interaction}
   */
  delete(interaction: InteractionIdentifier, options: DeleteInteractionOptions = {}): Promise<void> {
    return deleteInteraction(this.http, interaction, options);
  }

  /**
   * Lists the interaction models, with their voices and languages.
   *
   * @param options - The options of the request. `signal` aborts the request.
   * @returns The models.
   * @throws {@link SonioxHttpError} If the request fails, as described in {@link SonioxInteractionsAPI}.
   * @see {@link https://docs.soniox.com/api-reference/interactions/get_interaction_models | Get interaction models}
   */
  async listModels(options: InteractionRequestOptions = {}): Promise<InteractionModel[]> {
    const { signal } = options;
    const response = await this.http.request<GetInteractionModelsResponse>({
      method: 'GET',
      path: '/v1/interaction-models',
      ...(signal && { signal }),
    });
    return response.data.models;
  }
}
