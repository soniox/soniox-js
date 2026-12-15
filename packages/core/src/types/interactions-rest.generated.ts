/**
 * Interactions REST API types, generated from the Interactions operations of the OpenAPI document of the API.
 * The schemas the REST API shares with the WebSocket API come from interactions.generated.ts.
 * Do not edit.
 */

import type {
  InteractionInputAudioFormat,
  InteractionOpening,
  InteractionOutputAudioFormat,
  InteractionRecognitionContext,
  InteractionSampleRate,
  InteractionTool,
  InteractionTranscriptItem,
  InteractionWebSocketEndReason,
} from './interactions.generated.js';

export type InteractionVoiceGender = 'male' | 'female' | 'neutral';
export type InteractionVoiceAge = 'young' | 'middle_aged' | 'old';
/**
 * The status of the interaction.
 *
 * - `in_progress`: The interaction has not ended, including an interaction that is waiting for a client to connect.
 * - `completed`: The interaction ended with the end reason `client_stop`, `client_disconnect`, `max_duration` or `context_limit_exceeded`.
 * - `error`: The interaction ended with any other end reason, except `never_connected`.
 * - `rejected`: No client connected to the interaction before `expires_at`, and the interaction ended with the end reason `never_connected`.
 */
export type InteractionStatus = 'in_progress' | 'completed' | 'error' | 'rejected';
/**
 * The reason the interaction ended.
 *
 * - `client_stop`: The client sent `stop`.
 * - `client_disconnect`: The client closed the connection without sending `stop`, the connection dropped, or the client stopped answering pings.
 * - `max_duration`: The interaction reached `max_duration_ms`.
 * - `context_limit_exceeded`: The conversation grew beyond the size that the model can hold.
 * - `client_stalled`: The client stopped reading messages, and the messages that wait to be sent to the client exceeded the [unread message limit](https://docs.soniox.com/omnio/limits-and-quotas#unread-message-limit).
 * - `invalid_request`: The client sent a message that the WebSocket server does not accept, such as an audio message larger than the [maximum size of an audio message](https://docs.soniox.com/omnio/limits-and-quotas#max-audio-message-size).
 * - `tool_setup_failed`: The WebSocket server could not set up the tools, for example because it could not list the tools of an MCP server.
 * - `server_error`: A failure occurred on the Soniox side.
 * - `server_shutdown`: The WebSocket server shut down during the interaction. The client can resume the interaction to continue the conversation.
 * - `never_connected`: No client connected to the interaction before `expires_at`.
 * - `unknown`: The server could not classify the end reason.
 */
export type InteractionEndReason = InteractionWebSocketEndReason | 'unknown' | 'never_connected';

export interface InteractionModelLanguage {
  /**
   * 2-letter language code.
   */
  code: string;
  /**
   * Language name.
   */
  name: string;
}
export interface CreateInteractionPayload {
  /**
   * Instructions that define Omnio's role, behavior, business rules and procedures. The tool definitions count toward the same maximum length. See [Instructions](https://docs.soniox.com/omnio/instructions).
   * @minLength 1
   * @maxLength 32000
   */
  instructions: string;
  /**
   * Voice that Omnio speaks with: the `id` of a Soniox voice of the model, or the ID of a cloned voice of the project. See [Voices](https://docs.soniox.com/omnio/voices).
   * @minLength 1
   * @maxLength 128
   */
  voice: string;
  /**
   * Speaking speed, where 1 is the normal speed of the voice. Applies to the whole interaction. If not set, the default speed of the model is used. See [Speed](https://docs.soniox.com/omnio/voices#speed).
   * @minimum 0.7
   * @maximum 1.3
   */
  speed?: number | null | undefined;
  /**
   * Domain, names and terms that the user may say, to help Omnio recognize the speech of the user. Limited to the [maximum size of recognition context](https://docs.soniox.com/omnio/limits-and-quotas#max-recognition-context-size) of the model. See [Recognition context](https://docs.soniox.com/omnio/recognition-context).
   */
  recognition_context?: InteractionRecognitionContext | null | undefined;
  /**
   * Languages that the user is expected to speak, as codes from the `languages` of the model. Up to 20. Hints improve recognition and do not limit the languages that Omnio speaks. In a single-language interaction, only the initial language can be set. See [Languages](https://docs.soniox.com/omnio/languages).
   * @maxItems 20
   * @uniqueItems
   * @maxLength 10 (each item)
   */
  language_hints?: string[] | undefined;
  /**
   * Language that Omnio starts the interaction in, as a code from the `languages` of the model. If not set, the first language hint is used, or English if there are no hints. See [Languages](https://docs.soniox.com/omnio/languages).
   * @maxLength 10
   */
  initial_language?: string | null | undefined;
  /**
   * When `true`, Omnio keeps the whole interaction in the initial language. When `false`, Omnio answers in the language that the user speaks. If not set, Omnio follows the language of the user, unless the model runs every interaction in a single language. See [Languages](https://docs.soniox.com/omnio/languages).
   */
  single_language?: boolean | null | undefined;
  /**
   * The party that speaks first when the interaction starts. See [Opening](https://docs.soniox.com/omnio/opening).
   */
  opening?: InteractionOpening | undefined;
  /**
   * Tools that Omnio can call: `function` tools, which the connected client runs, and `webhook` tools and `mcp` servers, which Soniox calls over HTTPS. Up to 64 tools, including at most 8 MCP servers. The tool definitions share the 32,000-character limit with `instructions`. If the tools cannot be set up when the interaction starts, the interaction ends with `tool_setup_failed`. See [Tools](https://docs.soniox.com/omnio/tools) and [Limits & quotas](https://docs.soniox.com/omnio/limits-and-quotas#max-tools).
   * @maxItems 64
   */
  tools?: InteractionTool[] | undefined;
  /**
   * IANA time zone of the user, for example `Europe/Ljubljana`, for the current date and local time. If not set, UTC is used.
   * @maxLength 64
   */
  timezone?: string | null | undefined;
  /**
   * When `true`, the user can type: the server accepts `user_text` messages. When `false`, the server rejects them with `user_text_rejected`.
   * @default false
   */
  typing_enabled?: boolean | undefined;
  /**
   * When `true`, the server accepts `event` messages with the `source` `user`. When `false`, the server rejects them with `event_rejected`.
   * @default false
   */
  user_events_enabled?: boolean | undefined;
  /**
   * When `true`, the server accepts `event` messages with the `source` `system`. When `false`, the server rejects them with `event_rejected`.
   * @default false
   */
  system_events_enabled?: boolean | undefined;
  /**
   * Format of the audio that the client sends. With `auto`, the container format is detected from the stream (aac, aiff, amr, asf, flac, mp3, ogg, wav, webm). The other values are raw encodings.
   * @default "pcm_s16le"
   */
  input_audio_format?: InteractionInputAudioFormat | undefined;
  /**
   * Sample rate of the audio that the client sends, in Hz, for raw formats. If not set, 16000. Leave unset with `auto`.
   */
  input_sample_rate?: InteractionSampleRate | null | undefined;
  /**
   * Number of channels of the audio that the client sends, for raw formats: 1 or 2. Stereo is mixed down to mono. If not set, 1. Leave unset with `auto`.
   * @minimum 1
   * @maximum 2
   */
  input_num_channels?: number | null | undefined;
  /**
   * Format of the audio of Omnio's output.
   * @default "pcm_s16le"
   */
  output_audio_format?: InteractionOutputAudioFormat | undefined;
  /**
   * Sample rate of the audio of Omnio's output, in Hz. If not set, 8000 for `mulaw` and `alaw`, and 24000 for the other formats. `mulaw` and `alaw` support only 8000, `flac`, `aac` and `mp3` do not support 8000, and `opus` does not support 44100. See [Audio formats](https://docs.soniox.com/omnio/audio-formats#omnios-speech).
   */
  output_sample_rate?: InteractionSampleRate | null | undefined;
  /**
   * When `true`, `agent_output_audio` messages include per-character timestamps.
   * @default false
   */
  return_timestamps?: boolean | undefined;
  /**
   * When `true`, Omnio removes background noise and the voices of other people from the audio of the user. If not set, the default of the model is used. Disable voice isolation when several people share one microphone and Omnio should hear every speaker, or when the application already cleans the audio.
   */
  voice_isolation_enabled?: boolean | null | undefined;
  /**
   * Transport that carries the audio of the interaction. With `websocket`, the client sends and receives the audio over `ws_url`. With `webrtc`, the client connects a WebRTC peer connection with `webrtc_url` and `ice_servers`, and the audio formats are fixed: `pcm_s16le` at 16000 Hz, mono, for the input, and at 48000 Hz for the output. See [WebRTC](https://docs.soniox.com/omnio/webrtc).
   * @default "websocket"
   */
  transport?: 'websocket' | 'webrtc' | undefined;
  /**
   * Interaction model, for example `omnio-v1`. See [Get interaction models](https://docs.soniox.com/api-reference/interactions/get_interaction_models).
   */
  model: string;
  /**
   * Maximum time that the interaction can stay connected, in milliseconds. The interaction then ends with the end reason `max_duration`.
   * @minimum 1000
   * @maximum 7200000
   * @default 3600000
   */
  max_duration_ms?: number | undefined;
  /**
   * Identifier that the client chooses for the interaction, such as the ID of a user, a ticket or a call. Up to the [maximum length of client reference ID](https://docs.soniox.com/omnio/limits-and-quotas#max-client-reference-id-length).
   */
  client_reference_id?: string | null | undefined;
  /**
   * Earlier items of a conversation for Omnio to pick back up, in the shape of the items of the [transcript](https://docs.soniox.com/api-reference/interactions/get_interaction_transcript), so a transcript can be sent back unchanged. Up to 500 items and 50,000 characters. The items start the transcript of this interaction. See [Start from a history](https://docs.soniox.com/omnio/resume#start-from-a-history).
   * @maxItems 500
   */
  history?: InteractionTranscriptItem[] | null | undefined;
  /**
   * State of the application when the interaction starts, by name, such as the open page or the selected item. Up to 32 names of 1 to 64 letters, digits, `_`, `.` or `-`. Each value is text of up to 4,000 bytes, or `null` for a part of the application that no longer exists. Update the state later with `state` messages. See [State](https://docs.soniox.com/omnio/state).
   * @maxProperties 32
   * @pattern `[^\x00\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]` (each value)
   * @maxLength 4000 (each value)
   * @pattern `^[A-Za-z0-9_.-]{1,64}$` (each name)
   */
  initial_state?:
    | {
        [k: string]: string | null;
      }
    | null
    | undefined;
  /**
   * Time that a client has to connect to the interaction, in milliseconds. The temporary API key expires at the same time, returned as `expires_at`.
   * @minimum 1000
   * @maximum 3600000
   * @default 60000
   */
  connect_timeout_ms?: number | undefined;
}
/**
 * The parameters of the new connection. If the client leaves out a field, or sets it to `null`, the new interaction keeps the value of the interaction it resumes. The exceptions are `max_duration_ms`, `client_reference_id`, `initial_state` and `connect_timeout_ms`, which the new interaction does not inherit.
 *
 * The body of `POST /v1/interactions/{interaction_id}/resume`.
 */
export interface ResumeInteractionPayload {
  /**
   * The longest time that the interaction can stay connected, in milliseconds, from 1,000 to 7,200,000 (two hours). When the time runs out, the WebSocket server ends the interaction with the end reason `max_duration`. The new interaction does not inherit this value from the interaction it resumes.
   * @minimum 1000
   * @maximum 7200000
   * @default 3600000
   */
  max_duration_ms?: number | undefined;
  /**
   * The party that speaks first when the new interaction starts. If the client sets `mode` to `agent` without `text`, Omnio picks the conversation back up. If the client leaves the field out, or sets it to `null`, the new interaction keeps the opening of the interaction it resumes. See [Opening](https://docs.soniox.com/omnio/opening).
   */
  opening?: InteractionOpening | null | undefined;
  /**
   * The IANA time zone of the user, for example `Europe/Ljubljana`. Omnio knows the current date and the local time in this time zone. The server rejects an unknown time zone with the error type `invalid_request`. If the client leaves the field out, or sets it to `null`, the new interaction keeps the time zone of the interaction it resumes.
   * @maxLength 64
   */
  timezone?: string | null | undefined;
  /**
   * How fast Omnio speaks in the new interaction, from 0.7 to 1.3, where 1 is the normal speed of the voice. The client cannot change the speed during the interaction. If the client leaves the field out, or sets it to `null`, the new interaction keeps the speed of the interaction it resumes. The server rejects a speed outside the range with the error type `invalid_request`. See [Speed](https://docs.soniox.com/omnio/voices#speed).
   * @minimum 0.7
   * @maximum 1.3
   */
  speed?: number | null | undefined;
  /**
   * If `true`, the WebSocket server accepts `user_text` messages with the text that the user types, and Omnio knows that the user can type. If `false`, the WebSocket server rejects each `user_text` message with `user_text_rejected`. If the client leaves the field out, or sets it to `null`, the new interaction keeps the value of the interaction it resumes.
   */
  typing_enabled?: boolean | null | undefined;
  /**
   * If `true`, the WebSocket server accepts `event` messages with the `source` `user`, which report actions of the user other than speech. If `false`, the WebSocket server rejects these events with `event_rejected`. If the client leaves the field out, or sets it to `null`, the new interaction keeps the value of the interaction it resumes.
   */
  user_events_enabled?: boolean | null | undefined;
  /**
   * If `true`, the WebSocket server accepts `event` messages with the `source` `system`, which report events that happen outside the conversation. If `false`, the WebSocket server rejects these events with `event_rejected`. If the client leaves the field out, or sets it to `null`, the new interaction keeps the value of the interaction it resumes.
   */
  system_events_enabled?: boolean | null | undefined;
  /**
   * An identifier that the client chooses for the interaction, such as the ID of a user, a ticket or a call. The identifier must not exceed the [maximum length of client reference ID](https://docs.soniox.com/omnio/limits-and-quotas#max-client-reference-id-length). If the identifier is longer, the server rejects the configuration with the error type `invalid_request`. The new interaction does not inherit this value from the interaction it resumes.
   */
  client_reference_id?: string | null | undefined;
  /**
   * The state of the application as the new interaction starts, as in [Create interaction](https://docs.soniox.com/api-reference/interactions/create_interaction). The new interaction does not inherit the state of the interaction it resumes, which describes the application at an earlier time. The client can set a name to `null` to inform Omnio that a part of the application that the earlier interaction showed no longer exists. See [State](https://docs.soniox.com/omnio/state#resumed-interactions).
   * @maxProperties 32
   * @pattern `[^\x00\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]` (each value)
   * @maxLength 4000 (each value)
   * @pattern `^[A-Za-z0-9_.-]{1,64}$` (each name)
   */
  initial_state?:
    | {
        [k: string]: string | null;
      }
    | null
    | undefined;
  /**
   * Time that a client has to connect to the interaction, in milliseconds. The temporary API key expires at the same time, returned as `expires_at`.
   * @minimum 1000
   * @maximum 3600000
   * @default 60000
   */
  connect_timeout_ms?: number | undefined;
}
/**
 * The response of `POST /v1/interactions` and `POST /v1/interactions/{interaction_id}/resume`.
 */
export interface CreateInteractionResponse {
  /**
   * The ID of the interaction.
   * @format uuid
   */
  interaction_id: string;
  /**
   * The interaction model that the interaction runs.
   */
  model: string;
  /**
   * The WebSocket URL that the client must open. The URL already contains the `interaction_id` of the interaction.
   */
  ws_url: string;
  /**
   * The single-use temporary API key of the interaction. The client must pass the key when it opens `ws_url`, in the `Authorization` header or as a WebSocket subprotocol, and must not put the key in the URL. The key admits one connection, before `expires_at`.
   */
  temp_api_key: string;
  /**
   * The longest time that the interaction can stay connected, in milliseconds.
   */
  max_duration_ms: number;
  /**
   * The time by which a client must connect. After this time, the temporary API key no longer admits a connection, and the server ends the interaction with the status `rejected` and the end reason `never_connected`.
   * @format date-time
   */
  expires_at: string;
  /**
   * The ID of the interaction that this interaction continues, if the client created this interaction by resuming another one. Otherwise `null`.
   * @format uuid
   */
  resumed_from?: string | null | undefined;
  /**
   * The URL to which the client must send the SDP offer of its WebRTC peer connection, if the interaction uses the `webrtc` transport. Otherwise `null`. The client must send the offer with `POST`, and must authenticate the request with `temp_api_key` as a bearer token. The interaction also accepts a connection on `ws_url`, for a client whose WebRTC connection fails. See [WebRTC](https://docs.soniox.com/omnio/webrtc).
   */
  webrtc_url?: string | null | undefined;
  /**
   * The TURN servers through which the WebRTC peer connection of the client must relay its media, if the interaction uses the `webrtc` transport. Otherwise `null`. The client can pass the list unchanged as `iceServers` of the `RTCPeerConnection`. The credentials stay valid for longer than the maximum duration of the interaction.
   */
  ice_servers?: InteractionIceServer[] | null | undefined;
}
/**
 * A TURN server, in the shape of an entry of `iceServers` of an `RTCPeerConnection`.
 */
export interface InteractionIceServer {
  /**
   * The URLs of the TURN server, for UDP, TCP and TLS.
   */
  urls: string[];
  /**
   * The username of the TURN credential.
   */
  username?: string | null | undefined;
  /**
   * The password of the TURN credential.
   */
  credential?: string | null | undefined;
}
/**
 * The response of `GET /v1/interaction-models`.
 */
export interface GetInteractionModelsResponse {
  /**
   * The available interaction models.
   */
  models: InteractionModel[];
}
export interface InteractionModel {
  /**
   * The ID of the model, which the client sets as `model`.
   */
  id: string;
  /**
   * The display name of the model.
   */
  name: string;
  /**
   * The Soniox voices of the model. The client sets the `id` of a voice as `voice`.
   */
  voices: InteractionVoice[];
  /**
   * The languages that the model supports. The client can set their codes in `language_hints` and `initial_language`.
   */
  languages: InteractionModelLanguage[];
}
export interface InteractionVoice {
  /**
   * The ID of the voice, which the client sets as `voice`.
   */
  id: string;
  /**
   * A description of the voice.
   */
  description: string;
  /**
   * The gender of the voice.
   */
  gender: InteractionVoiceGender;
  /**
   * The perceived age of the speaker.
   */
  age: InteractionVoiceAge;
  /**
   * The accent of the voice, for example `american` or `british`.
   */
  accent: string;
  /**
   * Tags that describe the uses that the voice suits, for example `narration` or `conversational`.
   */
  use_case: string[];
  /**
   * Tags that describe the sound of the voice, for example `warm` or `energetic`.
   */
  style: string[];
}
/**
 * The response of `GET /v1/interactions`.
 */
export interface ListInteractionsResponse {
  /**
   * The interactions of this page, newest first.
   */
  interactions: InteractionSummary[];
  /**
   * The cursor of the next page, which the client can pass as `cursor`. The server always includes the field, and sets it to `null` on the last page, when there are no more interactions.
   */
  next_page_cursor: string | null;
}
export interface InteractionSummary {
  /**
   * The ID of the interaction.
   * @format uuid
   */
  interaction_id: string;
  /**
   * The interaction model that the interaction runs.
   */
  model: string;
  /**
   * The time when the server created the interaction.
   * @format date-time
   */
  created_at: string;
  /**
   * The time when a client connected to the interaction. `null` if no client has connected.
   * @format date-time
   */
  connected_at: string | null;
  /**
   * The time when the interaction ended. `null` while the interaction is in progress.
   * @format date-time
   */
  ended_at: string | null;
  /**
   * The connected time of the interaction, in milliseconds, from `connected_at` to `ended_at`. See [Billing](https://docs.soniox.com/omnio/limits-and-quotas#billing). `null` until the interaction ends.
   */
  duration_ms: number | null;
  /**
   * The longest time that the interaction can stay connected, in milliseconds.
   */
  max_duration_ms: number;
  status: InteractionStatus;
  /**
   * The reason the interaction ended. `null` while the interaction is in progress.
   */
  end_reason: InteractionEndReason | null;
  /**
   * A human-readable explanation of `end_reason`, or `null` if `end_reason` is sufficient. The text may change between releases.
   */
  end_reason_message: string | null;
  /**
   * The identifier that the client chose for the interaction, or `null`.
   */
  client_reference_id: string | null;
  /**
   * The ID of the interaction that this interaction continues, if the client created this interaction by resuming another one. Otherwise `null`.
   * @format uuid
   */
  resumed_from: string | null;
}
/**
 * The response of `GET /v1/interactions/{interaction_id}`.
 */
export interface InteractionResponse {
  /**
   * The ID of the interaction.
   * @format uuid
   */
  interaction_id: string;
  /**
   * The interaction model that the interaction runs.
   */
  model: string;
  /**
   * The time when the server created the interaction.
   * @format date-time
   */
  created_at: string;
  /**
   * The time when a client connected to the interaction. `null` if no client has connected.
   * @format date-time
   */
  connected_at: string | null;
  /**
   * The time when the interaction ended. `null` while the interaction is in progress.
   * @format date-time
   */
  ended_at: string | null;
  /**
   * The connected time of the interaction, in milliseconds, from `connected_at` to `ended_at`. See [Billing](https://docs.soniox.com/omnio/limits-and-quotas#billing). `null` until the interaction ends.
   */
  duration_ms: number | null;
  /**
   * The longest time that the interaction can stay connected, in milliseconds.
   */
  max_duration_ms: number;
  status: InteractionStatus;
  /**
   * The reason the interaction ended. `null` while the interaction is in progress.
   */
  end_reason: InteractionEndReason | null;
  /**
   * A human-readable explanation of `end_reason`, or `null` if `end_reason` is sufficient. The text may change between releases.
   */
  end_reason_message: string | null;
  /**
   * The identifier that the client chose for the interaction, or `null`.
   */
  client_reference_id: string | null;
  /**
   * The configuration that the interaction runs with, as the server stored it when it created the interaction. The configuration is not a copy of the request body that created the interaction.
   *
   * The configuration holds the fields of the create request that configure Omnio, such as `instructions`, `voice`, `recognition_context`, `language_hints`, `opening`, `tools`, `timezone`, the typing and event fields, and the audio fields. For each field that the client left out, the configuration holds the default value. For example, for a raw input format without `input_sample_rate`, the configuration holds `16000`. The configuration also holds `version`, a number that identifies the format of the stored configuration. Clients should ignore fields they do not recognize.
   *
   * The configuration does not hold `model`, `max_duration_ms` and `client_reference_id`, which the response returns as top-level fields, nor `connect_timeout_ms`, `history` and `initial_state`.
   *
   * The server masks the `url` and the value of each header of every `webhook` tool and `mcp` server, by replacing each with a run of `*` characters of the same length. The server keeps the names of the headers, and does not mask `function` tools.
   */
  config: {
    [k: string]: unknown;
  };
  /**
   * The ID of the interaction that this interaction continues, if the client created this interaction by resuming another one. Otherwise `null`.
   * @format uuid
   */
  resumed_from: string | null;
}
/**
 * The response of `GET /v1/interactions/{interaction_id}/transcript`.
 */
export interface GetInteractionTranscriptResponse {
  /**
   * The transcript items of this page, in the order that `sort` specifies.
   */
  transcript: InteractionTranscriptItem[];
  /**
   * The cursor of the next page, which the client can pass as `cursor`. The server always includes the field, and sets it to `null` on the last page, when there are no more items.
   */
  next_page_cursor: string | null;
}
