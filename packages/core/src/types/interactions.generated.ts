/**
 * Interactions WebSocket messages, generated from the AsyncAPI document of the API.
 * Do not edit.
 */

/**
 * The client must send this message as the first message on a connection initiated with a Soniox Project API key,
 * if it wishes to create and configure a fresh interaction.
 *
 * The fields of this message match that of [Create interaction](https://docs.soniox.com/api-reference/interactions/create_interaction) in the REST API,
 * except `connect_timeout_ms`.
 *
 * Clients must send `create` or `resume` within 10 seconds of connecting. The server will respond with [`interaction_ready`](https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready)
 * containing the new `interaction_id`.
 *
 * Clients may set the `history` field to inform Omnio of previous conversation. See [Start from a history](https://docs.soniox.com/omnio/resume#start-from-a-history).
 *
 * Clients may set the `initial_state` field to inform Omnio of the initial state of the app. See [State](https://docs.soniox.com/omnio/state).
 *
 * If the client sends an invalid `create` message, the server will respond with an [`error`](https://docs.soniox.com/api-reference/interactions/websocket-api#error) message and close the connection.
 */
export type InteractionCreateMessage = {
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
   * @default {"mode":"user"}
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
  type: 'create';
};
/**
 * The party that speaks first when the interaction starts.
 *
 * - `user`: The user speaks first, and Omnio responds when the user addresses Omnio.
 * - `agent`: Omnio speaks first. If the client sets `text`, Omnio speaks the text word for word. Otherwise Omnio writes its own opening, which in a resumed interaction picks the conversation back up where it left off.
 *
 * A resumed interaction opens as its own `opening` specifies, regardless of the party that spoke last in the conversation it resumes.
 */
export type InteractionOpening =
  | {
      /**
       * `user` if Omnio waits for the user to speak first, or `agent` if Omnio opens the conversation.
       * @default "user"
       */
      mode?: 'user' | undefined;
    }
  | {
      /**
       * `user` if Omnio waits for the user to speak first, or `agent` if Omnio opens the conversation.
       */
      mode: 'agent';
      /**
       * Opening line that Omnio speaks word for word. Only with the `mode` `agent`. If empty, Omnio writes its own opening.
       * @maxLength 1000
       */
      text?: string | undefined;
    };
/**
 * A tool that Omnio can call: a `function` tool, a `webhook` tool or an `mcp` server.
 */
export type InteractionTool = InteractionFunctionTool | InteractionWebhookTool | InteractionMcpServer;
/**
 * The format of the audio the client sends.
 *
 * - `auto`: a container format, which the server detects from the headers of the stream: aac, aiff, amr, asf, flac, mp3, ogg, wav or webm.
 * - `mulaw`, `alaw`: G.711.
 * - `pcm_*`: linear PCM, named by the sample type and the byte order.
 *
 * All formats except `auto` are raw audio. For raw audio, the server takes the sample rate and the channel count from `input_sample_rate` and `input_num_channels`.
 */
export type InteractionInputAudioFormat =
  | 'auto'
  | 'mulaw'
  | 'alaw'
  | 'pcm_s8'
  | 'pcm_u8'
  | 'pcm_s16le'
  | 'pcm_s16be'
  | 'pcm_u16le'
  | 'pcm_u16be'
  | 'pcm_s24le'
  | 'pcm_s24be'
  | 'pcm_u24le'
  | 'pcm_u24be'
  | 'pcm_s32le'
  | 'pcm_s32be'
  | 'pcm_u32le'
  | 'pcm_u32be'
  | 'pcm_f32le'
  | 'pcm_f32be'
  | 'pcm_f64le'
  | 'pcm_f64be';
/**
 * A sample rate, in Hz.
 */
export type InteractionSampleRate = 8000 | 16000 | 24000 | 44100 | 48000;
/**
 * The format of Omnio's audio. `pcm_f32le`, `pcm_s16le`, `mulaw` and `alaw` are raw mono audio, named as in `InputAudioFormat`.
 * Clients can play raw formats most easily as the server sends the chunks. The other formats are encoded formats.
 */
export type InteractionOutputAudioFormat =
  'pcm_f32le' | 'pcm_s16le' | 'mulaw' | 'alaw' | 'wav' | 'aac' | 'mp3' | 'opus' | 'flac';
/**
 * One item of the transcript of an interaction, discriminated by `type`. The `history` of a new interaction takes the same items.
 */
export type InteractionTranscriptItem =
  | InteractionTranscriptUserInput
  | InteractionTranscriptAgentOutput
  | InteractionTranscriptAgentSilence
  | InteractionTranscriptInterruption
  | InteractionTranscriptEvent
  | InteractionTranscriptToolCall
  | InteractionTranscriptToolResult;
/**
 * The origin of an event.
 *
 * - `user`: something the user did besides speaking, such as clicking a button.
 * - `system`: something that happened elsewhere, such as an order that shipped.
 */
export type InteractionEventSource = 'user' | 'system';
/**
 * The outcome of a tool call.
 *
 * - `ok`: the tool returned its output.
 * - `error`: the call failed or timed out. For a call that timed out, the output is `no result arrived in time`.
 * - `cancelled`: the interaction ended while the call was running, before the tool returned any output.
 */
export type InteractionToolStatus = 'ok' | 'error' | 'cancelled';
/**
 * Clients must use this message to answer a [`tool_call`](https://docs.soniox.com/api-reference/interactions/websocket-api#tool_call) for a `function` tool, with the same `call_id`.
 * The client must set exactly one of `result` or `error`, and should serialize structured data as JSON.
 * See [Function tools](https://docs.soniox.com/omnio/tools#function-tools).
 *
 * If the server responds to a `tool_result` with [`message_rejected`](https://docs.soniox.com/api-reference/interactions/websocket-api#message_rejected), the call stays open, and the client should send a corrected `tool_result`.
 *
 * The server ignores a `tool_result` for a call that is no longer waiting for its result, such as a call the server has already cancelled with
 * [`tool_cancel`](https://docs.soniox.com/api-reference/interactions/websocket-api#tool_cancel).
 */
export type InteractionClientToolResultMessage =
  | {
      type: 'tool_result';
      /**
       * The `call_id` of the `tool_call` this message answers.
       */
      call_id: string;
      /**
       * The output of the tool, which Omnio reads as it is. The output must be at most 65,536 bytes in UTF-8,
       * after the server removes U+0000 and unpaired surrogates.
       *
       * If the output is larger, the server does not pass it to Omnio. Instead, the server ends the call as failed,
       * informs Omnio that the tool result was too large, and sends a [`tool_result`](https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result-1) message with `status` `error`.
       * The server does not reject the message, and ignores any further `tool_result` the client sends for the same `call_id`.
       */
      result: string;
      /**
       * The client must leave out `error`, or set it to `null`, when it sets `result`.
       */
      error?: null | undefined;
    }
  | {
      type: 'tool_result';
      /**
       * The `call_id` of the `tool_call` this message answers.
       */
      call_id: string;
      /**
       * The client must leave out `result`, or set it to `null`, when it sets `error`.
       */
      result?: null | undefined;
      /**
       * The reason the call failed. The reason, with non-ASCII characters escaped as in JSON, must be at most 65,536 bytes.
       *
       * If the reason is larger, the server does not pass it to Omnio. Instead, the server informs Omnio that the tool result was too large.
       * The call still ends as failed, and the server sends a [`tool_result`](https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result-1) message with `status` `error`.
       * The server does not reject the message, and ignores any further `tool_result` the client sends for the same `call_id`.
       */
      error: string;
    };
/**
 * The reason an interaction ended.
 *
 * - `client_stop`: the client sent `stop`.
 * - `client_disconnect`: the client closed the connection, or stopped answering pings, without sending `stop`.
 * - `client_stalled`: the client stopped reading messages, and the messages that wait to be sent to the client exceeded the [unread message limit](https://docs.soniox.com/omnio/limits-and-quotas#unread-message-limit).
 * - `max_duration`: the interaction reached its `max_duration_ms`.
 * - `context_limit_exceeded`: the conversation grew past the capacity of the model.
 * - `invalid_request`: the client sent a message that the server rejects during the interaction, such as an audio message larger than the [maximum size of an audio message](https://docs.soniox.com/omnio/limits-and-quotas#max-audio-message-size).
 * - `tool_setup_failed`: the server could not set up the tools, for example because it failed to list the tools of an MCP server.
 * - `server_error`: a failure occurred on the server.
 * - `server_shutdown`: the server shut down.
 */
export type InteractionWebSocketEndReason =
  | 'max_duration'
  | 'client_stop'
  | 'client_disconnect'
  | 'client_stalled'
  | 'server_error'
  | 'server_shutdown'
  | 'tool_setup_failed'
  | 'invalid_request'
  | 'context_limit_exceeded';
/**
 * The cause of the cancellation of one of Omnio's outputs.
 *
 * - `user`: the user talked over the output, or typed.
 * - `agent`: Omnio stopped its own speech, for example to respond to an event or a tool result.
 * - `app`: the client sent `stop_agent_output`.
 * - `error`: the server stopped the output because of a failure.
 * - `shutdown`: the interaction ended.
 */
export type InteractionAgentOutputCancelCause = 'user' | 'agent' | 'app' | 'error' | 'shutdown';
/**
 * A JSON message the client sends, discriminated by `type`.
 */
export type InteractionClientMessage =
  | InteractionCreateMessage
  | InteractionResumeMessage
  | InteractionPositionMessage
  | InteractionUserTextMessage
  | InteractionEventMessage
  | InteractionStateMessage
  | InteractionClientToolResultMessage
  | InteractionStopAgentOutputMessage
  | InteractionStopMessage;
/**
 * A JSON message the server sends, discriminated by `type`.
 */
export type InteractionServerMessage =
  | InteractionReadyMessage
  | InteractionEndedMessage
  | InteractionErrorMessage
  | InteractionMessageRejectedMessage
  | InteractionUserHearingMessage
  | InteractionUserInputMessage
  | InteractionEventRecordedMessage
  | InteractionUserTextRejectedMessage
  | InteractionEventRejectedMessage
  | InteractionStateRejectedMessage
  | InteractionAgentOutputStartMessage
  | InteractionAgentOutputTextMessage
  | InteractionAgentOutputAudioMessage
  | InteractionAgentOutputTextEndMessage
  | InteractionAgentOutputEndMessage
  | InteractionAgentOutputCancelMessage
  | InteractionAgentOutputHeardMessage
  | InteractionToolStartMessage
  | InteractionToolCallMessage
  | InteractionToolPendingMessage
  | InteractionToolCancelMessage
  | InteractionServerToolResultMessage
  | InteractionPlaybackPositionMessage
  | InteractionIceRestartMessage;

/**
 * The server sends this message only on the data channel.
 * The server plays Omnio's speech on the audio track of the peer connection, and reports how far the user has heard each output, with the fields of [`position`](https://docs.soniox.com/api-reference/interactions/websocket-api#position).
 * The server sends the message about every 250 ms of played audio, when an output has no more audio to play, when an output ends, and after [`agent_output_cancel`](https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_cancel).
 * Clients can use the reports to reveal Omnio's text as Omnio speaks.
 */
export interface InteractionPlaybackPositionMessage {
  type: 'playback_position';
  /**
   * The index the server assigned to the output in `agent_output_start`.
   */
  output_index: number;
  /**
   * The number of seconds of the output's audio that the user has heard, by the estimate of the server, counted from the start of the output.
   */
  played_s: number;
  /**
   * `true` when the user has heard the output to its end, or when the server has stopped the output after `agent_output_cancel`.
   */
  done: boolean;
}
/**
 * The server sends this message only on the data channel, to ask the client to restart ICE.
 * The client should restart ICE when it receives this message, whatever the `reason`, and send the new offer to the session URL of the peer connection.
 * The interaction continues on the new network path.
 * The server sends the message again while the peer connection stays on the network path that the server asked the client to leave.
 * If the client does not restart ICE, the peer connection may break, and the server then ends the interaction with the end reason `client_disconnect`.
 * See [Recover from a network change](https://docs.soniox.com/omnio/webrtc#recover-from-a-network-change).
 */
export interface InteractionIceRestartMessage {
  type: 'ice_restart';
  /**
   * The reason why the server asks for the restart.
   * `turn_draining` indicates that the TURN server that relays the peer connection will shut down.
   * The server may add new reasons, and clients should restart ICE for any reason.
   */
  reason: string;
}
/**
 * The domain, names and terms that help Omnio recognize the speech of the user correctly. The size of the context, which the server counts as the number of its characters plus the number of its entries, must not exceed the [maximum size of recognition context](https://docs.soniox.com/omnio/limits-and-quotas#max-recognition-context-size) of the model.
 */
export interface InteractionRecognitionContext {
  /**
   * Facts about the conversation as key-value pairs, for example the domain or the name of the user.
   */
  general?: InteractionRecognitionContextItem[] | null | undefined;
  /**
   * Background information about the conversation, as free text.
   */
  text?: string | null | undefined;
  /**
   * Words and names that the user may say, for example product names or jargon.
   */
  terms?: string[] | null | undefined;
}
/**
 * One fact about the conversation, as a key and a value.
 */
export interface InteractionRecognitionContextItem {
  /**
   * The key of the fact, for example `domain`.
   */
  key: string;
  /**
   * The value of the fact, for example `dentistry`.
   */
  value: string;
}
/**
 * A tool that the connected client runs. When Omnio calls the tool, the WebSocket server sends a `tool_call` message, and the client must answer with a `tool_result` message. If the client does not answer within `timeout_seconds`, the WebSocket server sends `tool_cancel`, and ends the call as failed.
 *
 * The name of a tool must not start with `snx_`, in any case. `parameters` must be nested at most 64 levels deep, and must not contain NaN or Infinity.
 */
export interface InteractionFunctionTool {
  /**
   * Name of the tool, unique within the interaction: letters, digits, `_`, `.` and `-`.
   * @pattern `^[a-zA-Z0-9_.-]+$`
   * @minLength 1
   * @maxLength 64
   */
  name: string;
  /**
   * Description that informs Omnio what the tool does and when to use it.
   * @maxLength 1024
   */
  description: string;
  /**
   * JSON Schema of the arguments of the tool, up to 12,000 characters when serialized.
   */
  parameters: {
    [k: string]: unknown;
  };
  /**
   * The type of the tool, `function`.
   */
  type: 'function';
  /**
   * Time that the client has to answer a call with `tool_result`, in seconds.
   * @minimum 1
   * @default 60
   */
  timeout_seconds?: number | undefined;
}
/**
 * A tool that the WebSocket server runs. For each call, the WebSocket server sends the arguments as the JSON body of a POST request to `url`. If the endpoint responds with a 2xx status and a JSON body, Omnio reads the body as the result of the tool. If the endpoint responds with an error status or a body that is not JSON, or does not respond within `timeout_seconds`, the WebSocket server ends the call as failed, and informs Omnio of the failure.
 *
 * The name of a tool must not start with `snx_`, in any case. `parameters` must be nested at most 64 levels deep, and must not contain NaN or Infinity. The client must not set `X-Soniox-` headers, which the server reserves.
 */
export interface InteractionWebhookTool {
  /**
   * Name of the tool, unique within the interaction: letters, digits, `_`, `.` and `-`.
   * @pattern `^[a-zA-Z0-9_.-]+$`
   * @minLength 1
   * @maxLength 64
   */
  name: string;
  /**
   * Description that informs Omnio what the tool does and when to use it.
   * @maxLength 1024
   */
  description: string;
  /**
   * JSON Schema of the arguments of the tool, up to 12,000 characters when serialized.
   */
  parameters: {
    [k: string]: unknown;
  };
  /**
   * The type of the tool, `webhook`.
   */
  type: 'webhook';
  /**
   * Public HTTPS URL of the endpoint, on port 443. Soniox sends a POST request with the arguments as the JSON body. Masked when the interaction is retrieved with the REST API.
   * @pattern `^https://([^/?#@]*@)?(\[[^\]/?#@]*\]|[^/?#@:\[\]]+)(:443)?([/?#]|$)`
   * @maxLength 2048
   */
  url: string;
  /**
   * Headers sent with each request, such as `Authorization`. Only `Authorization` and `X-*` headers, up to 32. The values are masked when the interaction is retrieved with the REST API.
   * @maxProperties 32
   * @pattern `^(?![\t\x0b\x0c\x1c-\x1f \x85\xa0])[\x01-\x09\x0b\x0c\x0e-\xff]*$` (each value)
   * @maxLength 256 (each value)
   * @pattern ``^(?![Xx]-[Ss][Oo][Nn][Ii][Oo][Xx]-)([Aa][Uu][Tt][Hh][Oo][Rr][Ii][Zz][Aa][Tt][Ii][Oo][Nn]|[Xx]-[!#$%&'*+\-.^_`|~0-9A-Za-z]*)$`` (each name)
   * @maxLength 256 (each name)
   */
  headers?:
    | {
        [k: string]: string;
      }
    | undefined;
  /**
   * Time to wait for the response, in seconds.
   * @minimum 1
   * @maximum 30
   * @default 10
   */
  timeout_seconds?: number | undefined;
  /**
   * When `true`, the `X-Soniox-Interaction-Id` and `X-Soniox-Client-Reference-Id` headers are added to each request.
   * @default false
   */
  send_session_headers?: boolean | undefined;
}
/**
 * A remote MCP server. When the interaction starts, the WebSocket server lists the tools of the MCP server with a `tools/list` request, and Omnio knows each tool as `{server_label}_{tool}`. The WebSocket server runs each call as a `tools/call` request, as for a webhook tool. If the WebSocket server cannot list the tools, or the MCP server does not list a tool of `allowed_tools`, the WebSocket server ends the interaction with the end reason `tool_setup_failed`.
 *
 * The label must not make the tool names start with `snx_`, in any case. The client must not set `X-Soniox-` headers, which the server reserves.
 */
export interface InteractionMcpServer {
  /**
   * The type of the tool, `mcp`.
   */
  type: 'mcp';
  /**
   * Label of the MCP server, unique among the MCP servers of the interaction: up to 32 letters, digits, `_` and `-`. The names of its tools start with the label: `{server_label}_{tool}`.
   * @pattern `^[a-zA-Z0-9_-]{1,32}$`
   */
  server_label: string;
  /**
   * Public HTTPS URL of the MCP server, on port 443. The MCP server must support the Streamable HTTP transport. Masked when the interaction is retrieved with the REST API.
   * @pattern `^https://([^/?#@]*@)?(\[[^\]/?#@]*\]|[^/?#@:\[\]]+)(:443)?([/?#]|$)`
   * @maxLength 2048
   */
  url: string;
  /**
   * Headers sent with each request, such as `Authorization`. Only `Authorization` and `X-*` headers, up to 32. The values are masked when the interaction is retrieved with the REST API.
   * @maxProperties 32
   * @pattern `^(?![\t\x0b\x0c\x1c-\x1f \x85\xa0])[\x01-\x09\x0b\x0c\x0e-\xff]*$` (each value)
   * @maxLength 256 (each value)
   * @pattern ``^(?![Xx]-[Ss][Oo][Nn][Ii][Oo][Xx]-)([Aa][Uu][Tt][Hh][Oo][Rr][Ii][Zz][Aa][Tt][Ii][Oo][Nn]|[Xx]-[!#$%&'*+\-.^_`|~0-9A-Za-z]*)$`` (each name)
   * @maxLength 256 (each name)
   */
  headers?:
    | {
        [k: string]: string;
      }
    | undefined;
  /**
   * Tools of the MCP server that Omnio can use. If not set, Omnio can use all the tools that the MCP server lists.
   * @maxItems 128
   * @maxLength 64 (each item)
   */
  allowed_tools?: string[] | null | undefined;
  /**
   * Time to wait for each request, including the request that lists the tools, in seconds.
   * @minimum 1
   * @maximum 30
   * @default 10
   */
  timeout_seconds?: number | undefined;
  /**
   * When `true`, the `X-Soniox-Interaction-Id` and `X-Soniox-Client-Reference-Id` headers are added to each request.
   * @default false
   */
  send_session_headers?: boolean | undefined;
}
/**
 * The input of the user, spoken or typed.
 */
export interface InteractionTranscriptUserInput {
  type: 'user_input';
  /**
   * The words that the user said or typed.
   */
  text: string;
  /**
   * `true` if the user typed the input instead of speaking it, including an input in which the user both spoke and typed.
   * @default false
   */
  typed?: boolean | undefined;
}
/**
 * Omnio's output.
 */
export interface InteractionTranscriptAgentOutput {
  type: 'agent_output';
  /**
   * The words that Omnio spoke. If Omnio stopped speaking before the end of the output, the text holds only the part that the user heard.
   */
  text: string;
}
/**
 * A point where Omnio chose to stay silent.
 */
export interface InteractionTranscriptAgentSilence {
  type: 'agent_silence';
}
/**
 * The user talked over Omnio's output at this point, after part of the output had played.
 */
export interface InteractionTranscriptInterruption {
  type: 'interruption';
}
/**
 * An `event` message that the client sent, which reports an action of the user other than speech (`user`), or an event that happened elsewhere (`system`).
 */
export interface InteractionTranscriptEvent {
  type: 'event';
  /**
   * The content of the event, as the client sent it.
   */
  content: string;
  /**
   * `user` if the user caused the event, or `system` if the event happened elsewhere.
   */
  source: InteractionEventSource;
}
/**
 * A call that Omnio made to a tool.
 */
export interface InteractionTranscriptToolCall {
  type: 'tool_call';
  /**
   * The ID of the call, which pairs the call with its result.
   */
  call_id: string;
  /**
   * The name of the tool. In a `history`, the name must not start with `snx_`, in any case.
   */
  name: string;
  /**
   * The arguments of the call, as JSON text.
   */
  arguments: string;
}
/**
 * The outcome of a tool call.
 */
export interface InteractionTranscriptToolResult {
  type: 'tool_result';
  /**
   * The ID of the call.
   */
  call_id: string;
  /**
   * The result of the tool, or the description of the error. Empty if the call was cancelled.
   */
  output: string;
  /**
   * `ok` if the call succeeded, `error` if the call failed, or `cancelled` if the call ended without a result, for example because the user interrupted Omnio.
   */
  status: InteractionToolStatus;
}
/**
 * The client must send this message as the first message on a connection initiated with a Soniox Project API key,
 * if it wishes to create an interation which is the continuation of another interaction, inheriting its history.
 *
 * The fields of this message match that of [Resume interaction](https://docs.soniox.com/api-reference/interactions/resume_interaction) in the REST API, except `connect_timeout_ms`.
 *
 * Clients must send `create` or `resume` within 10 seconds of connecting. The server will respond with [`interaction_ready`](https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready)
 * containing the new `interaction_id`.
 *
 * The resumed interaction does not inherit the state of the previous interaction. Clients using state should set the `initial_state` field to inform Omnio of the current state of the app, which may differ from the state at the time the previous interaction was ended.
 * See [State](https://docs.soniox.com/omnio/state).
 *
 * If the client sends an invalid `resume` message, the server will respond with an [`error`](https://docs.soniox.com/api-reference/interactions/websocket-api#error) message and close the connection.
 *
 * If the client leaves out a field, or sets it to `null`, the new interaction keeps the value of the interaction it resumes. The exceptions are `max_duration_ms`, `client_reference_id` and `initial_state`, which the new interaction does not inherit.
 */
export interface InteractionResumeMessage {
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
  type: 'resume';
  /**
   * The ID of the ended interaction that the new interaction continues.
   * @format uuid
   */
  interaction_id: string;
}
/**
 * Clients must use this message to report how far they have played the audio of each of Omnio's outputs.
 *
 * While an output is playing, the client should send `position` with `done: false` about every 250 ms.
 * Omnio uses these reports to track the part of an output that the user heard, in case the output stops before the client has played all of it.
 *
 * When the client has played an output completely, or has stopped an output on [`agent_output_cancel`](https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_cancel), the client must send `position` with `done: true` for the output.
 * The client must send `done: true` only once for each output.
 * If the server cancels an output for which the client has already sent `done: true`, the client does not need to send it again.
 *
 * If the client does not send `position` messages, Omnio will assume that the user has not heard its output.
 */
export interface InteractionPositionMessage {
  type: 'position';
  /**
   * The index the server assigned to the output in `agent_output_start`.
   */
  output_index: number;
  /**
   * The number of seconds of the output's audio the client has played, counted from the start of the output.
   * The client should take this value from the playback position of its audio output, not from the amount of audio it has received.
   */
  played_s: number;
  /**
   * `true` when the client has played the output to its end, or has stopped it after `agent_output_cancel`.
   */
  done: boolean;
}
/**
 * Clients can use this message to send text that the user typed. The server accepts `user_text` messages only if `typing_enabled` is set for the interaction.
 *
 * Omnio treats the text as a finished utterance. If Omnio is not speaking, Omnio responds immediately. If Omnio is speaking, Omnio treats the text as the user talking over it.
 * The server sends the text back to the client as a [`user_input`](https://docs.soniox.com/api-reference/interactions/websocket-api#user_input) message, the same way as for speech.
 *
 * The server limits the length of the text to the [maximum length of user text](https://docs.soniox.com/omnio/limits-and-quotas#max-user-text-length),
 * and the rate of `user_text` messages to the [user text rate](https://docs.soniox.com/omnio/limits-and-quotas#user-text-and-event-rate).
 * If the client sends a message over a limit, the server will drop the message and respond with
 * [`user_text_rejected`](https://docs.soniox.com/api-reference/interactions/websocket-api#user_text_rejected). The interaction continues.
 * See [Typed input](https://docs.soniox.com/omnio/conversation#typed-input).
 */
export interface InteractionUserTextMessage {
  type: 'user_text';
  /**
   * The text the user typed. The text must not exceed the [maximum length of user text](https://docs.soniox.com/omnio/limits-and-quotas#max-user-text-length),
   * measured in bytes of UTF-8 after the server removes U+0000 and unpaired surrogates.
   * If the text is longer, the server drops the message and responds with `user_text_rejected` with the reason `too_long`. The interaction continues.
   */
  text: string;
}
/**
 * Clients can use this message to inform Omnio of an event that Omnio should know about.
 * The server accepts events only if the field for the source of the event, `user_events_enabled` or `system_events_enabled`, is `true` for the interaction.
 * See [Events](https://docs.soniox.com/omnio/events).
 *
 * Clients can serialize structured data in `content` as JSON or use other encodings.
 * Clients can also use a `system` event to give Omnio an instruction, either a one-time instruction or a rule for the rest of the interaction. Omnio follows the instruction in full. See [Instructions in system events](https://docs.soniox.com/omnio/events#instructions-in-system-events).
 *
 * The server limits the length of `content` to the [maximum length of user text](https://docs.soniox.com/omnio/limits-and-quotas#max-user-text-length),
 * and the rate of events to the [event rate](https://docs.soniox.com/omnio/limits-and-quotas#user-text-and-event-rate).
 * If the client sends an event over a limit, the server will drop the event and respond with
 * [`event_rejected`](https://docs.soniox.com/api-reference/interactions/websocket-api#event_rejected). The interaction continues.
 * For each event it accepts, the server will send an [`event_recorded`](https://docs.soniox.com/api-reference/interactions/websocket-api#event_recorded) message
 * at the place of the event in the conversation.
 *
 * While the user is quiet, Omnio considers each event immediately. While the user is speaking, Omnio can consider the event before the user finishes,
 * and considers the event immediately if the client set `allow_interrupting_user`.
 * If Omnio is speaking when the server receives the event, Omnio decides whether to stop speaking. For each output Omnio stops, the server will send
 * [`agent_output_cancel`](https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_cancel) with cause `agent`.
 */
export interface InteractionEventMessage {
  type: 'event';
  /**
   * The event, as text. Omnio reads the text as it is. The text must not exceed the [maximum length of user text](https://docs.soniox.com/omnio/limits-and-quotas#max-user-text-length),
   * measured in bytes of UTF-8 after the server removes U+0000 and unpaired surrogates.
   * If the text is longer, the server drops the event and responds with `event_rejected` with the reason `too_long`. The interaction continues.
   */
  content: string;
  /**
   * Whether the user caused the event (`user`), or the event happened elsewhere (`system`).
   */
  source: InteractionEventSource;
  /**
   * If `true`, Omnio considers the event immediately, even while the user is speaking. Omnio may then talk over the user, and still decides whether the event calls for a response.
   * If `false`, and the server receives the event while the user is speaking, Omnio can consider the event before the user finishes, but does not consider the event immediately.
   * See [Urgent events](https://docs.soniox.com/omnio/events#urgent-events).
   * @default false
   */
  allow_interrupting_user?: boolean | undefined;
}
/**
 * Clients can use this message to inform Omnio of the current state of one part of the app, under a name the client chooses.
 * Omnio works with the latest content of each name. Omnio never starts speaking in response to a `state` message.
 * Clients can set `content` to `null` to clear the name. See [State](https://docs.soniox.com/omnio/state).
 *
 * Clients should serialize structured data in `content` as JSON.
 *
 * The server limits the size of `content` to 4,000 bytes in UTF-8, the number of names to 32,
 * and the rate of `state` messages to the [state update rate](https://docs.soniox.com/omnio/limits-and-quotas#state-update-rate).
 * If the client sends a message over a limit, the server will respond with
 * [`state_rejected`](https://docs.soniox.com/api-reference/interactions/websocket-api#state_rejected).
 * If the client sends a malformed message, such as one with an invalid name, without `content`, or with blank content, the server will respond with
 * [`message_rejected`](https://docs.soniox.com/api-reference/interactions/websocket-api#message_rejected).
 */
export interface InteractionStateMessage {
  type: 'state';
  /**
   * The name the client gives to this part of the state, such as `page`. A name consists of 1 to 64 letters, digits, `_`, `.` or `-`.
   * An interaction holds at most 32 names, including the names in `initial_state` and the names the client has cleared.
   * @pattern `^[A-Za-z0-9_.-]{1,64}$`
   */
  name: string;
  /**
   * The current state of this part of the app, as text of at most 4,000 bytes in UTF-8.
   * Clients can set `content` to `null` to clear the name, which informs Omnio that this part of the app no longer exists.
   * To indicate that this part of the app is empty, the client should describe it in words, such as "Nothing selected", or clear the name.
   *
   * The server removes U+0000 and unpaired surrogates, then rejects content that is empty or consists only of whitespace.
   * @pattern `[^\x00\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]`
   */
  content: string | null;
}
/**
 * Clients can use this message to stop Omnio's current output, and the outputs Omnio has queued behind it, the same way as when the user interrupts Omnio.
 * The interaction continues. Clients can use this message to implement a mute or skip button.
 * See [Stop Omnio's speech](https://docs.soniox.com/omnio/playback-and-interruptions#stop-omnios-speech).
 *
 * For each output Omnio stops, the server will send [`agent_output_cancel`](https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_cancel) with cause `app`,
 * followed by [`agent_output_heard`](https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_heard).
 * If Omnio is not speaking, the server ignores the message.
 *
 * Omnio does not respond to the stop on its own. If the client wants Omnio to react to the stop, the client should send an
 * [`event`](https://docs.soniox.com/api-reference/interactions/websocket-api#event) right after `stop_agent_output`.
 */
export interface InteractionStopAgentOutputMessage {
  type: 'stop_agent_output';
}
/**
 * Clients can use this message to end the interaction. The server will send any remaining messages.
 *
 * If some audio agent output is still playing, the server will record it as interrupted based on the progress the client has reported with `position` message.
 * Then the server will send [`interaction_ended`](https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended) with reason `client_stop`, and close the connection.
 *
 * If the client closes the connection without sending `stop`, the server also ends the interaction.
 */
export interface InteractionStopMessage {
  type: 'stop';
}
/**
 * The server always sends this message first, once the interaction is connected and running.
 * Clients should configure their audio input and playback according to the formats, sample rates and channel count in this message.
 * A client that did not create the interaction, such as a browser that connects with a temporary API key, learns the input audio format only from this message.
 * If the client cannot send audio in the input format, the client should close the connection, because the server cannot detect audio in another raw format.
 */
export interface InteractionReadyMessage {
  type: 'interaction_ready';
  /**
   * The ID of the interaction. A client that created the interaction on this connection learns the ID from this field.
   * @format uuid
   */
  interaction_id: string;
  /**
   * The format of the audio the client sends, set by `input_audio_format` when the interaction was created.
   */
  input_format: InteractionInputAudioFormat;
  /**
   * The sample rate of the audio the client sends, in Hz. `null` for the `auto` input format, where the container of the stream specifies the sample rate.
   */
  input_sample_rate: InteractionSampleRate | null;
  /**
   * The number of channels of the audio the client sends: 1 or 2. `null` for the `auto` input format, where the container of the stream specifies the channels.
   * @minimum 1
   * @maximum 2
   */
  input_num_channels: number | null;
  /**
   * The sample rate of Omnio's audio, in Hz.
   */
  output_sample_rate: InteractionSampleRate;
  /**
   * The format of Omnio's audio.
   */
  output_format: InteractionOutputAudioFormat;
}
/**
 * The server sends this message when the interaction is over, and closes the connection right after.
 *
 * Clients should branch on `reason`, which stays stable across releases.
 * `reason` and `message` match the `end_reason` and `end_reason_message` fields of the interaction in the REST API.
 * See [End reasons](https://docs.soniox.com/omnio/managing-interactions#end-reasons).
 */
export interface InteractionEndedMessage {
  type: 'interaction_ended';
  /**
   * The reason the interaction ended.
   */
  reason: InteractionWebSocketEndReason;
  /**
   * A human-readable explanation, or `null` when `reason` is sufficient. The text may change between releases.
   */
  message: string | null;
}
/**
 * The server sends this message when a fatal error occurs.
 *
 * If the error occurs before the interaction starts, during authentication or while the server processes `create` or `resume`, the server closes the connection right after sending `error`.
 * If the error occurs during the interaction, the server sends [`interaction_ended`](https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended) after `error`, and then closes the connection.
 * In both cases, the server closes the connection with the close code `1000`.
 *
 * Clients should branch on `error_type`. Support requests should include the `request_id`.
 * See [Error types](https://docs.soniox.com/api-reference/interactions/websocket-api#error-types) and [Errors](https://docs.soniox.com/api-reference/errors).
 */
export interface InteractionErrorMessage {
  type: 'error';
  /**
   * The HTTP status code of the error, such as 400.
   */
  error_code: number;
  /**
   * The type of the error, which stays stable across releases. The server sends the following error types over the WebSocket, each with its `error_code`:
   *
   * - `invalid_request` (400): Before the interaction starts, the client sent a `create` or `resume` message that is invalid or not JSON, or sent a message of another type as its first message.
   *   During the interaction, the client sent an audio message larger than the [maximum size of an audio message](https://docs.soniox.com/omnio/limits-and-quotas#max-audio-message-size), or the server could not set up the tools.
   *   During the interaction, the server then sends `interaction_ended` with reason `invalid_request` or `tool_setup_failed`.
   * - `model_not_available` (400): The client specified an unknown model in `create`, or specified in `resume` an interaction whose model is no longer available.
   * - `voice_not_found`, `voice_not_ready`, `voice_not_prepared`, `voice_failed` (400):
   *   The server cannot use the cloned voice that the client specified in `create`, or the cloned voice of the interaction that the client specified in `resume`.
   * - `unauthenticated` (401): The client did not send a key, sent a malformed or wrong key, or sent a malformed `interaction_id`.
   *   The server also sends this error type if the client sends a temporary key without the `interaction_id` the key was created for,
   *   or a temporary key that was already used, has expired, or belongs to another interaction.
   * - `organization_balance_exhausted`, `organization_monthly_budget_exhausted`,
   *   `project_monthly_budget_exhausted` (402): The balance of the organization, or the corresponding budget, is exhausted.
   * - `permission_denied` (403): The project API key does not have the necessary permission.
   * - `interaction_not_found` (404): The client specified in `resume` an interaction that does not exist in this project, or an interaction that never connected.
   * - `request_timeout` (408): The client did not send a `create` or `resume` message within 10 seconds of connecting.
   * - `interaction_in_progress` (409): The client specified in `resume` an interaction that has not ended.
   * - `interaction_not_resumable` (409): The client specified in `resume` an interaction that was created with an earlier version of the API.
   * - `limit_exceeded` (429): The project reached a limit on the rate of connections opened with a project API key, on concurrent interactions, or on stored interactions.
   * - `internal_error` (500): A failure occurred on the Soniox side. During the interaction, the server then sends `interaction_ended` with reason `server_error`.
   * - `service_unavailable` (503): The server is at capacity or shutting down. Clients should retry later.
   */
  error_type: string;
  /**
   * A human-readable explanation. The text may change between releases.
   */
  error_message: string;
  /**
   * A link to the documentation of the error type.
   */
  more_info: string;
  /**
   * The ID of the interaction, if an interaction exists at the time of the error.
   * The server leaves out the field when no interaction exists yet, for example when the server rejects a `create` message,
   * refuses a `resume` message with `interaction_in_progress`, or rejects a connection with a project API key before the client creates or resumes an interaction.
   */
  request_id?: string | undefined;
  /**
   * The problems with the fields of a rejected `create` or `resume` message, one item per problem.
   * The server includes `validation_errors` only if it rejected the message because of problems with its fields.
   */
  validation_errors?: InteractionValidationErrorDetail[] | undefined;
}
/**
 * One problem with a `create` or `resume` message. The REST API reports the same problems for
 * the same body in its `validation_errors`.
 */
export interface InteractionValidationErrorDetail {
  /**
   * The type of the problem, as the REST API reports it, such as `missing`, `value_error`, `literal_error` or `string_too_long`.
   * The set of types is open: the server may report types that this document does not list, and clients should not rely on a fixed list.
   */
  error_type: string;
  /**
   * The path of the field with the problem, such as `language_hints.0`.
   */
  location: string;
  /**
   * A human-readable explanation of the problem.
   */
  message: string;
}
/**
 * The server sends this message when it cannot use a message the client sent. The server drops that message, and the interaction continues.
 *
 * - `invalid_json`: the message is not valid JSON.
 * - `invalid_message`: the message is valid JSON, but not a usable message. For example, the message is not an object, is nested too deeply,
 *   contains a non-finite number, or is of a known type but has a missing or mistyped field.
 * - `unknown_type`: the message has no `type`, or has a type that the server does not accept during the interaction, including `create` and `resume`.
 *
 * If the server rejects a `tool_result`, the tool call stays open.
 */
export interface InteractionMessageRejectedMessage {
  type: 'message_rejected';
  /**
   * The reason the server rejected the message:
   * `invalid_json` if the message is not valid JSON,
   * `invalid_message` if the message is valid JSON but not a usable message (it is not an object, is nested too deeply, contains a non-finite number, or is of a known type but has a missing or mistyped field),
   * and `unknown_type` if the message has no `type`, or has a type that the server does not accept during the interaction, including `create` and `resume`.
   */
  reason: 'invalid_json' | 'unknown_type' | 'invalid_message';
  /**
   * A description of the problem with the message. For `invalid_message`, the description lists each field with a problem.
   * The text may change between releases.
   */
  message: string;
  /**
   * The `type` of the rejected message, if the type is one that the server accepts during the interaction.
   * The server sets the field to `null` if the message is not valid JSON, is not a JSON object, is nested too deeply,
   * has no `type`, or has a type that the server does not accept during the interaction, such as `create` or `resume`.
   * The server always includes the field.
   */
  message_type: ('position' | 'tool_result' | 'user_text' | 'event' | 'state' | 'stop_agent_output' | 'stop') | null;
}
/**
 * The server sends live snapshots of the user's words as Omnio hears them. Clients can display the snapshots as captions.
 * Each snapshot replaces the previous one.
 *
 * The server sends an empty snapshot when it retracts the words, when the words enter the conversation,
 * or when Omnio treats the words as an acknowledgement and keeps talking over them.
 */
export interface InteractionUserHearingMessage {
  type: 'user_hearing';
  /**
   * The start of the utterance, which the server has finalized and will not change.
   */
  final: string;
  /**
   * The rest of the utterance after `final`, which the server may still change.
   */
  nonfinal: string;
}
/**
 * The server sends this message when the user's words enter the conversation as final.
 * Clients should display the words in place of the [`user_hearing`](https://docs.soniox.com/api-reference/interactions/websocket-api#user_hearing) caption.
 *
 * The server usually sends one `user_input` for one continuous stretch of user input, once the user has finished speaking or has sent typed text.
 * If Omnio acted while the user was still speaking, for example by calling a tool with a value the user had just said, or by talking over the user,
 * the server splits the user input into pieces. The server sends one `user_input` for each piece, with the messages about Omnio's actions between them.
 * If the client sends an [`event`](https://docs.soniox.com/api-reference/interactions/websocket-api#event) with `allow_interrupting_user`, the server can split the user input the same way.
 */
export interface InteractionUserInputMessage {
  type: 'user_input';
  /**
   * The user's words. If Omnio acted while the user was still speaking, the server sends one continuous stretch of user input as several `user_input` messages,
   * with the messages about Omnio's actions between them.
   */
  text: string;
  /**
   * `true` if the user typed the input instead of speaking it, including an input in which the user both spoke and typed.
   * The `user_input` item of the [transcript](https://docs.soniox.com/api-reference/interactions/get_interaction_transcript) has the same value.
   */
  typed: boolean;
}
/**
 * The server sends this message when an [event](https://docs.soniox.com/api-reference/interactions/websocket-api#event) that the client sent enters the conversation, at the place of the event in the conversation.
 * The `source` and `content` fields match the ones the client sent.
 */
export interface InteractionEventRecordedMessage {
  type: 'event_recorded';
  /**
   * The event, as Omnio reads it.
   */
  content: string;
  /**
   * Whether the user caused the event (`user`), or the event happened elsewhere (`system`).
   */
  source: InteractionEventSource;
}
/**
 * The server sends this message when it drops a [`user_text`](https://docs.soniox.com/api-reference/interactions/websocket-api#user_text) message. The interaction continues.
 * The client may send the text again later, or send a shorter text.
 */
export interface InteractionUserTextRejectedMessage {
  type: 'user_text_rejected';
  /**
   * The reason the server rejected the text:
   * `too_long` if the text exceeds the [maximum length of user text](https://docs.soniox.com/omnio/limits-and-quotas#max-user-text-length),
   * `rate_limited` if the client exceeded the [user text rate](https://docs.soniox.com/omnio/limits-and-quotas#user-text-and-event-rate),
   * and `typing_disabled` if `typing_enabled` is not set for the interaction.
   */
  reason: 'too_long' | 'rate_limited' | 'typing_disabled';
  /**
   * A human-readable explanation. The text may change between releases.
   */
  message: string;
}
/**
 * The server sends this message when it drops an [event](https://docs.soniox.com/api-reference/interactions/websocket-api#event). The interaction continues.
 */
export interface InteractionEventRejectedMessage {
  type: 'event_rejected';
  /**
   * The reason the server rejected the event:
   * `too_long` if the content exceeds the [maximum length of user text](https://docs.soniox.com/omnio/limits-and-quotas#max-user-text-length),
   * `rate_limited` if the client exceeded the [event rate](https://docs.soniox.com/omnio/limits-and-quotas#user-text-and-event-rate),
   * and `events_disabled` if the field for the source of the event, `user_events_enabled` or `system_events_enabled`, is not `true` for the interaction.
   */
  reason: 'too_long' | 'rate_limited' | 'events_disabled';
  /**
   * A human-readable explanation. The text may change between releases.
   */
  message: string;
}
/**
 * The server sends this message when it drops a [`state`](https://docs.soniox.com/api-reference/interactions/websocket-api#state) message. The name keeps its earlier content, and the interaction continues.
 * After a `rate_limited` rejection, the client should send the latest content of the name again a little later.
 */
export interface InteractionStateRejectedMessage {
  type: 'state_rejected';
  /**
   * The reason the server rejected the state:
   * `too_long` if the content exceeds 4,000 bytes in UTF-8,
   * `rate_limited` if the client exceeded the [state update rate](https://docs.soniox.com/omnio/limits-and-quotas#state-update-rate),
   * and `too_many_names` if the interaction already holds the maximum number of names.
   */
  reason: 'too_long' | 'rate_limited' | 'too_many_names';
  /**
   * The `name` of the rejected message.
   */
  name: string;
  /**
   * A human-readable explanation. The text may change between releases.
   */
  message: string;
}
/**
 * The server sends this message when Omnio begins a new output.
 * All later `agent_output_*` messages about the output, and all [`position`](https://docs.soniox.com/api-reference/interactions/websocket-api#position) messages the client sends about it,
 * identify the output by its `output_index`. The server numbers Omnio's outputs on this connection in increasing order, starting from 0, and may skip values.
 *
 * For each output, the server sends `agent_output_start`, then `agent_output_text` and `agent_output_audio` chunks, then `agent_output_text_end` and `agent_output_end`.
 * For an output that Omnio, the user or the client stops, the server also sends `agent_output_cancel` and `agent_output_heard`.
 *
 * The server may send a new `agent_output_start` while the client is still playing the previous output.
 * Clients should queue the new output, and play it right after the previous one, without a gap.
 * See [Running a conversation](https://docs.soniox.com/omnio/conversation).
 *
 * Omnio can start an output without any new input from the client, such as after a silence.
 * Omnio can also start an output while the user is still speaking, to respond to the words the user has said so far,
 * or to an [`event`](https://docs.soniox.com/api-reference/interactions/websocket-api#event) that the client sent with `allow_interrupting_user`.
 */
export interface InteractionAgentOutputStartMessage {
  type: 'agent_output_start';
  /**
   * The index of the new output. The server numbers Omnio's outputs on this connection in increasing order, starting from 0, and may skip values.
   */
  output_index: number;
}
/**
 * The server sends the text of the output in chunks, in the order Omnio speaks the text.
 */
export interface InteractionAgentOutputTextMessage {
  type: 'agent_output_text';
  /**
   * The index the server assigned to the output in `agent_output_start`.
   */
  output_index: number;
  /**
   * The next chunk of the output's text.
   */
  text: string;
}
/**
 * The server sends the audio of the output in chunks, base64-encoded in the output format of the interaction.
 * The server may send an empty `audio` field when the message carries only `timestamps`.
 */
export interface InteractionAgentOutputAudioMessage {
  type: 'agent_output_audio';
  /**
   * The index the server assigned to the output in `agent_output_start`.
   */
  output_index: number;
  /**
   * The audio chunk, base64-encoded in the output format of the interaction. The server may send an empty string.
   */
  audio: string;
  /**
   * The timing of the characters in the chunk. `null` unless `return_timestamps` is set for the interaction.
   */
  timestamps: InteractionAudioTimestamps | null;
}
/**
 * The timing of the characters in one audio chunk. This object has the same shape and field names as the `timestamps` object of the TTS WebSocket API.
 */
export interface InteractionAudioTimestamps {
  /**
   * The characters of the chunk, in speaking order.
   */
  characters: string[];
  /**
   * The time each character starts, in seconds from the start of the output's audio.
   */
  character_start_times_seconds: number[];
  /**
   * The time each character ends, in seconds from the start of the output's audio.
   */
  character_end_times_seconds: number[];
}
/**
 * The server sends the whole text of the output after the last text chunk.
 * Clients should replace the text chunks they collected with this text.
 */
export interface InteractionAgentOutputTextEndMessage {
  type: 'agent_output_text_end';
  /**
   * The index the server assigned to the output in `agent_output_start`.
   */
  output_index: number;
  /**
   * The whole text of the output.
   */
  text: string;
}
/**
 * The server sends this message after the last audio chunk of the output.
 * Clients should finish playing the audio they have buffered for the output.
 */
export interface InteractionAgentOutputEndMessage {
  type: 'agent_output_end';
  /**
   * The index the server assigned to the output in `agent_output_start`.
   */
  output_index: number;
}
/**
 * The server sends this message to cancel one of Omnio's outputs.
 *
 * The client must stop playing the output immediately, and drop its unplayed audio, even if the server has already sent `agent_output_end` for the output.
 * The client should fade the audio out over a short time, such as 10 to 100 milliseconds, instead of stopping it at full volume, which the user hears as a click.
 * Then the client must send a [`position`](https://docs.soniox.com/api-reference/interactions/websocket-api#position) message with `done: true` for the output.
 * The client must count the faded audio as played in that position.
 * If the client has already sent `done: true` for the output, the client does not need to send it again.
 *
 * Clients must handle the cancellation the same way regardless of `cause`, and should use `cause` only for display.
 * For example, clients can use `cause` to avoid marking an output as interrupted by the user when the user did not interrupt it.
 *
 * After `agent_output_cancel`, the server sends [`agent_output_heard`](https://docs.soniox.com/api-reference/interactions/websocket-api#agent_output_heard).
 */
export interface InteractionAgentOutputCancelMessage {
  type: 'agent_output_cancel';
  /**
   * The index the server assigned to the output in `agent_output_start`.
   */
  output_index: number;
  /**
   * The cause of the cancellation.
   */
  cause: InteractionAgentOutputCancelCause;
}
/**
 * After cancelling an output, the server sends part of the transcript of the output that it believes (based on the position reports of the client) the user has actually heard.
 * Clients should replace the displayed text of the output with this text.
 * If the text is empty, Omnio believes the user heard none of the output, and clients should remove the output from their display.
 *
 * This is always the last message the server sends for that `output_index`.
 */
export interface InteractionAgentOutputHeardMessage {
  type: 'agent_output_heard';
  /**
   * The index the server assigned to the output in `agent_output_start`.
   */
  output_index: number;
  /**
   * The part of the output's text that the user heard.
   */
  text: string;
}
/**
 * The server sends this message when Omnio starts a call to a tool of any kind.
 * Clients can use this message for display: whichever party runs the tool, the client can follow the progress of each call by its `call_id`.
 * See [Tools](https://docs.soniox.com/omnio/tools).
 */
export interface InteractionToolStartMessage {
  type: 'tool_start';
  /**
   * The ID of the call. The server repeats this ID in every later message about the call.
   */
  call_id: string;
  /**
   * The name of the tool.
   */
  name: string;
  /**
   * The arguments Omnio chose for the call, as JSON text.
   */
  arguments: string;
}
/**
 * The server sends this message when Omnio calls a `function` tool.
 * The client should parse and validate `arguments` before acting on them. The client must run the tool,
 * and answer with [`tool_result`](https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result) within the `timeout_seconds` of the tool.
 *
 * The server never sends `tool_call` for `webhook` and `mcp` tools, because the server runs those tools itself.
 */
export interface InteractionToolCallMessage {
  type: 'tool_call';
  /**
   * The ID of the call. The client must repeat this ID in its `tool_result`.
   */
  call_id: string;
  /**
   * The name of the tool.
   */
  name: string;
  /**
   * The arguments Omnio chose for the call, as JSON text.
   */
  arguments: string;
}
/**
 * The server sends this message repeatedly while the tool call is waiting for its result.
 */
export interface InteractionToolPendingMessage {
  type: 'tool_pending';
  /**
   * The ID the server assigned to the tool call in `tool_start`.
   */
  call_id: string;
}
/**
 * The server sends this message when the tool call times out, or when the interaction ends while the call is running.
 * The client should stop working on the call if possible.
 * The server ignores a `tool_result` that the client sends after `tool_cancel`.
 */
export interface InteractionToolCancelMessage {
  type: 'tool_cancel';
  /**
   * The ID the server assigned to the tool call in `tool_start`.
   */
  call_id: string;
}
/**
 * The server sends this message with the outcome it recorded in the conversation for the tool call.
 * This is always the last message the server sends for that `call_id`.
 *
 * This message is distinct from the [`tool_result`](https://docs.soniox.com/api-reference/interactions/websocket-api#tool_result) message the client sends.
 */
export interface InteractionServerToolResultMessage {
  type: 'tool_result';
  /**
   * The ID the server assigned to the tool call in `tool_start`.
   */
  call_id: string;
  /**
   * The outcome of the call.
   */
  status: InteractionToolStatus;
  /**
   * The text Omnio read as the outcome of the call: the result of the tool, or a description of the error. Empty for a cancelled call.
   */
  output: string;
}

/** The `type` of every JSON message the client sends, at run time. */
export const INTERACTION_CLIENT_MESSAGE_TYPES = [
  'create',
  'resume',
  'position',
  'user_text',
  'event',
  'state',
  'tool_result',
  'stop_agent_output',
  'stop',
] as const satisfies readonly InteractionClientMessage['type'][];

/** The `type` of every JSON message the server sends, at run time. */
export const INTERACTION_SERVER_MESSAGE_TYPES = [
  'interaction_ready',
  'interaction_ended',
  'error',
  'message_rejected',
  'user_hearing',
  'user_input',
  'event_recorded',
  'user_text_rejected',
  'event_rejected',
  'state_rejected',
  'agent_output_start',
  'agent_output_text',
  'agent_output_audio',
  'agent_output_text_end',
  'agent_output_end',
  'agent_output_cancel',
  'agent_output_heard',
  'tool_start',
  'tool_call',
  'tool_pending',
  'tool_cancel',
  'tool_result',
  'playback_position',
  'ice_restart',
] as const satisfies readonly InteractionServerMessage['type'][];
