/**
 * A voice conversation with Omnio in the browser, with the microphone and the
 * player wired in.
 */

import {
  ConnectionError,
  Conversation,
  ConversationRegions,
  InteractionToolError,
  StateError,
  TypedEmitter,
  connectTargetFromGrant,
  followUtterances,
  OmnioActions,
  OmnioForm,
  omnioActTool,
  omnioFillTool,
  omnioLookTool,
  omnioShowTool,
  omnioUiTools,
} from '@soniox/core';
import type {
  AgentAudioFormat,
  AgentAudioReporter,
  AgentAudioSink,
  InteractionAppState,
  ConversationAppStateContent,
  ConversationAppStateManager,
  InteractionClientGrant,
  ConversationConnectTarget,
  ConversationEvents,
  ConversationOptions,
  ConversationEndInfo,
  ConversationStopOptions,
  ConversationLogStore,
  InteractionReadyMessage,
  InteractionSessionOptions,
  ConversationSnapshot,
  ConversationStatus,
  ConversationToolHandler,
  ConversationToolHandlers,
  ConversationRegionsOptions,
  InteractionConnectionHealth,
  InteractionTool,
  OmnioAction,
  OmnioActionDef,
  OmnioConfirm,
  OmnioFormOptions,
  OmnioFormSchema,
} from '@soniox/core';
import type { InteractionEventSource } from '@soniox/core/interactions-wire';

import { AgentAudioPlayer, preloadAgentPlayerWorklet } from './audio/agent-player.js';
import type { AgentAudioPlayerOptions } from './audio/agent-player.js';
import { AudioPermissionError, AudioUnavailableError } from './audio/errors.js';
import { createInteractionAudioContext, resumeAudioContext } from './audio/interaction-audio.js';
import type { ResumeAudioContextResult } from './audio/interaction-audio.js';
import { acquireMicrophoneStream } from './audio/media-stream.js';
import {
  DEFAULT_PCM_MICROPHONE_CONSTRAINTS,
  PcmMicrophoneSource,
  preloadPcmMicrophoneWorklet,
} from './audio/pcm-microphone.js';
import type { PcmMicrophoneOptions } from './audio/pcm-microphone.js';
import { holdWorkletLoads } from './audio/worklets/load.js';
import { waitUntilOnline, watchConnection } from './connection-watch.js';
import { ConversationForm } from './forms/form.js';
import type { ConversationFormOptions } from './forms/form.js';
import type { PermissionResolver } from './permissions/types.js';
import { DomRegions } from './regions.js';
import type { ConversationRegionHandle, ConversationRegionHighlight, ConversationRegionOptions } from './regions.js';
import { ConversationSelection } from './selection.js';
import type { ConversationSelectionOptions } from './selection.js';

const RESUME_TIMEOUT_MS = 1500;
/** The default of `hold.audio_ms`, which also limits the audio recorded before `interaction_ready`. */
const DEFAULT_HOLD_AUDIO_MS = 10000;
/** The defaults of `resume_on_connection_lost`. */
const DEFAULT_RESUME_ATTEMPTS = 6;
const DEFAULT_RESUME_DELAY_MS = 1000;
/** The longest wait between two attempts, unless `delay_ms` is longer. */
const MAX_RESUME_DELAY_MS = 8000;
/** The longest wait of an automatic resume for the browser to come back online. */
const RESUME_OFFLINE_MS = 60000;
/** The longest wait of an automatic resume for `get_grant`: a request on a changing network can hang. */
const RESUME_GRANT_MS = 20000;
/**
 * The wait after the browser's `online` event before an ICE restart. A network change fires the event before the
 * new network carries traffic, and an earlier restart fails.
 */
const ONLINE_SETTLE_MS = 1000;

/** The `resume_on_connection_lost` option of a {@link BrowserConversation}. */
export type BrowserConversationAutoResume = {
  /**
   * The number of resumes that the conversation tries after one dropped
   * connection. A positive integer.
   *
   * @defaultValue 6
   */
  attempts?: number | undefined;
  /**
   * The wait, in milliseconds, in the `resuming` state before the first
   * attempt calls `get_grant`. A non-negative number. The wait doubles before
   * each later attempt, up to 8 seconds, or up to `delay_ms` if it is longer.
   *
   * @defaultValue 1000
   */
  delay_ms?: number | undefined;
};

/** The context that a {@link BrowserConversation} passes to its `get_grant` option. */
export type BrowserConversationGrantContext = {
  /**
   * The app state for the
   * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#initial_state | initial_state}
   * of the new interaction.
   *
   * For a resume, the object holds every name of the app state, and a cleared
   * name holds `null`. For a new interaction, the object holds only the names
   * that have content. The backend should pass the object unchanged in the
   * create request, or in the
   * {@link https://docs.soniox.com/api-reference/interactions/resume_interaction#initial_state | initial_state}
   * of the resume request.
   */
  initial_state: InteractionAppState;
  /**
   * The id of the interaction to resume, or `null` for a new interaction.
   *
   * When the application calls {@link BrowserConversation.resume}, the field
   * holds the `interaction_id` of its options, or else the id of the
   * interaction of the latest connection that became ready. When the
   * application calls {@link BrowserConversation.start}, the field is `null`.
   * The field is also `null` for a resume without `interaction_id` if no
   * connection of the conversation has become ready.
   */
  resume_interaction_id: string | null;
  /**
   * The UI tools of the page: the four UI tools, or none (see {@link BrowserConversation.uiTools}). Send them to the backend with the grant request: `createGrant`
   * of `@soniox/node` takes them as `ui_tools`, and another backend appends them to the `tools` of the interaction.
   * A resume keeps the tools of the interaction it resumes.
   */
  ui_tools: InteractionTool[];
  /**
   * A signal that aborts when the conversation no longer needs the grant:
   * when the application calls `stop()`, `dispose()`, `start()` or `resume()`
   * before the grant arrives. Pass it to `fetch()` so the request stops too,
   * and the backend does not create an interaction that nobody joins. After
   * the abort, the conversation ignores the grant and the error of the
   * function.
   */
  signal: AbortSignal;
};

/**
 * The function that gets a grant for a new interaction from the backend.
 *
 * The `get_grant` option of a {@link BrowserConversation} has this type. `G`
 * is the type of the grant, including the fields that the backend adds. The
 * `grant` field of the snapshot holds the grant as the function returned it.
 */
export type BrowserConversationGetGrant<G extends InteractionClientGrant = InteractionClientGrant> = (
  context: BrowserConversationGrantContext
) => G | Promise<G>;

/**
 * The microphone setting of a {@link BrowserConversation}.
 *
 * - `true` opens the microphone with the default constraints.
 * - `false` makes the conversation text only. The conversation does not ask
 *   the browser for the microphone, and streams silence at the pace of a
 *   microphone instead.
 * - A `MediaTrackConstraints` object opens the microphone with these
 *   constraints, applied over the default constraints.
 * - A function opens the microphone with the constraints that the function
 *   returns, applied over the default constraints. The conversation calls the
 *   function each time it opens the microphone, before it asks the browser.
 *
 * The default constraints are `channelCount: 1`, `echoCancellation: false`,
 * `noiseSuppression: false` and `autoGainControl: false`: the browser
 * applies no processing of its own. Set `echoCancellation: true` to let the
 * browser cancel the echo of Omnio's speech, for example on a device that
 * plays it through speakers.
 */
export type BrowserConversationMicrophone =
  boolean | MediaTrackConstraints | (() => MediaTrackConstraints | Promise<MediaTrackConstraints>);

/**
 * The options of a {@link BrowserConversation}: the options of a
 * {@link Conversation} except `playback`, and the options of the browser audio.
 *
 * `G` is the type of the grant that `get_grant` returns, including the fields
 * that the backend adds.
 */
export type BrowserConversationOptions<G extends InteractionClientGrant = InteractionClientGrant> = Omit<
  ConversationOptions,
  'playback'
> & {
  /**
   * The function that gets a grant for a new interaction from the backend, for
   * example with `createGrant` of the Node SDK.
   *
   * {@link BrowserConversation.start} calls the function after it has tried to
   * open the microphone, with `resume_interaction_id` set to `null`.
   * {@link BrowserConversation.resume} calls the function with the id of the
   * interaction to resume, and the backend should resume that interaction, for
   * example with `resumeGrant` of the Node SDK.
   *
   * The grant must hold `ws_url` and `temp_api_key` as strings. The `ws_url`
   * can be relative, or use `http:` or `https:`, for a backend that proxies the
   * WebSocket. The session then resolves the URL against `location.href`, and
   * replaces `http:` with `ws:` and `https:` with `wss:`.
   */
  get_grant: BrowserConversationGetGrant<G>;
  /**
   * The microphone setting. The `microphone` option of
   * {@link BrowserConversation.start} overrides it for the conversation that
   * `start()` begins.
   *
   * @defaultValue true
   */
  microphone?: BrowserConversationMicrophone | undefined;
  /**
   * The behavior of the conversation when it cannot open the microphone.
   *
   * The conversation cannot open the microphone when the user or the browser
   * denies access, when no microphone is available or readable, or when the
   * function of the `microphone` option throws. With `'fail'`, the
   * conversation ends with the cause `error`, and the promise of
   * {@link BrowserConversation.start} or {@link BrowserConversation.resume}
   * rejects with the error. With `'text'`, the conversation goes on without
   * the microphone and streams silence. The `microphone_status` field of the
   * snapshot then holds `'blocked'`, and `microphone_error` holds the error.
   *
   * The option applies when `start()` or `resume()` opens the microphone. It
   * does not apply to {@link BrowserConversation.openMicrophone}.
   *
   * @defaultValue 'fail'
   */
  microphone_fallback?: 'fail' | 'text' | undefined;
  /**
   * Records the user's audio from the moment the conversation opens the
   * microphone, before the connection is ready, so that the server receives
   * the speech of a user who speaks first.
   *
   * Without this option, the conversation starts recording when the server
   * sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready},
   * and the user's speech before that is lost.
   *
   * With this option, {@link BrowserConversation.start}, and
   * {@link BrowserConversation.resume} of an ended conversation, start the
   * microphone source at `input_sample_rate` while they fetch the grant. The
   * conversation holds the audio, at most the latest `hold.audio_ms`, and
   * sends the held audio when the server sends `interaction_ready`. The
   * `input_sample_rate` must equal the
   * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#input_sample_rate | input_sample_rate}
   * that the backend sets for the interaction. If the server reports another
   * sample rate, the conversation drops the held audio and ends with the cause
   * `error`, and the promise of `start()` or `resume()` rejects with an
   * {@link AudioUnavailableError}.
   *
   * The option suits an application in which the user speaks first. If Omnio
   * speaks first, the held speech of the user reaches the server together
   * with the start of Omnio's opening.
   */
  record_before_ready?: { input_sample_rate: number } | undefined;
  /**
   * Whether the conversation connects over WebRTC when the grant offers it.
   *
   * When the backend creates the interaction with the `webrtc`
   * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#transport | transport},
   * the grant holds a `webrtc_url` and `ice_servers`. The conversation then
   * sends the microphone on the audio track of a WebRTC peer connection, and
   * plays Omnio's speech from the remote track with an `<audio>` element, so
   * that the browser can cancel the echo of Omnio's speech. The server reports
   * the playback position, and restarts the connection on a new network path
   * after a network change. When the peer connection fails before the
   * interaction is ready, the conversation falls back to the WebSocket of the
   * interaction, with the microphone source and the player, and emits the
   * error of the peer connection as a `warning`.
   *
   * On the WebRTC transport, the conversation taps the microphone track and
   * the remote track for the `microphone_audio` and `played_audio` events,
   * each only while the event has a listener, and the `player` and
   * `pcm_microphone` options do not apply. With `record_before_ready`, the conversation records the
   * microphone with the microphone source before the grant arrives, and
   * connects over the WebSocket.
   *
   * With `false`, the conversation always connects over the WebSocket.
   *
   * @defaultValue true
   * @see {@link https://docs.soniox.com/omnio/webrtc | WebRTC}
   */
  webrtc?: boolean | undefined;
  /**
   * If `true`, the player plays Omnio's audio silently. Muting does not change
   * the playback timing or the position reports.
   *
   * @defaultValue false
   */
  speaker_muted?: boolean | undefined;
  /**
   * The AudioContext that the microphone and the player share.
   *
   * Without this option, the conversation creates an AudioContext at the
   * sample rate of the device each time `start()` begins a conversation or
   * `resume()` continues an ended one, and closes the context when the
   * conversation ends. The conversation does not close a context that the
   * application passes here. Such a context should run at the sample rate of
   * the device, as a context from {@link createInteractionAudioContext} does.
   */
  audio_context?: AudioContext | undefined;
  /** The options of the player of Omnio's audio. See {@link AgentAudioPlayerOptions}. */
  player?: AgentAudioPlayerOptions | undefined;
  /** The options of the microphone source. The constraints come from the `microphone` option. */
  pcm_microphone?: Omit<PcmMicrophoneOptions, 'constraints'> | undefined;
  /**
   * The options of the session of each connection. The session always sends
   * the temporary API key in the WebSocket subprotocol
   * (`auth_transport: 'protocol-list'`). The conversation sets the WebRTC
   * options of the session itself: see the `webrtc` option.
   */
  session_options?: Omit<InteractionSessionOptions, 'auth_transport' | 'webrtc'> | undefined;
  /**
   * Resumes the conversation by itself after the connection drops.
   *
   * Without this option, a dropped connection ends the conversation with the
   * cause `connection_lost`, and the application decides whether to call
   * {@link BrowserConversation.resume}.
   *
   * With this option, the conversation emits `ended` with the cause
   * `connection_lost`, and then resumes as `resume()` does, without the
   * application. The microphone, the player and the AudioContext keep
   * running, and the transcript and the app state carry over. The
   * conversation waits in the `resuming` state before each attempt, first
   * for `delay_ms` and then longer each time, and holds the user's audio, text
   * and events meanwhile. While the browser is offline, the conversation waits
   * for it to come back online, for at most 60 seconds, after which the
   * conversation makes no more attempts. An attempt also fails if
   * `get_grant` takes longer than 20 seconds. If an attempt
   * fails, the conversation emits `error` and `ended` as a failed `resume()`
   * does, and tries again, up to `attempts` attempts. When the
   * last attempt fails, the conversation ends with the cause `error`, as a
   * failed `resume()` does, and releases the audio. A connection that becomes
   * ready resets the count.
   *
   * The conversation resumes only after the browser reports the connection as
   * closed or failed, or a send fails. On the WebSocket transport, that can
   * take a long time after the device changes networks. The
   * `connection_health_change` event reports sooner that a connection may be
   * lost, and the application can then call {@link BrowserConversation.resume}.
   *
   * The server can take longer to notice the loss, and until then it refuses to
   * resume the interaction. The backend should wait for the interaction to
   * end, with the `wait_for_end_ms` option of the Node SDK.
   *
   * The conversation does not resume by itself after any other end, and stops
   * trying when the application calls `start()`, `resume()`, `stop()` or
   * `dispose()`. `get_grant` receives the id of the dropped interaction as
   * `resume_interaction_id`, as at a call of `resume()`.
   */
  resume_on_connection_lost?: BrowserConversationAutoResume | undefined;
  /**
   * Whether the conversation ends when the user closes the tab or leaves the
   * page.
   *
   * When the browser fires `pagehide`, the conversation sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop | stop}
   * if the connection is ready, and then closes the connection and releases
   * the audio, as {@link BrowserConversation.dispose} does. It does not wait
   * for
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended},
   * because the page is going away. The server ends the interaction with the
   * reason `client_stop`, and not `client_disconnect`. The conversation ends
   * with the cause `closed`.
   *
   * If the browser keeps the page in its back/forward cache, the conversation
   * has already ended when the user comes back, and the application can call
   * `start()` or `resume()`.
   *
   * With `false`, the conversation ignores `pagehide`.
   *
   * @defaultValue true
   */
  stop_on_page_hide?: boolean | undefined;
  /**
   * Whether the conversation connects the forms that carry
   * `data-omnio-form`, as {@link BrowserConversation.connectForm} does.
   *
   * From the first `start()` or `resume()` until `dispose()`, the
   * conversation connects each element of the page with `data-omnio-form`,
   * named by the value of the attribute, and each one that appears later. It
   * disconnects a form when its element leaves the page or loses the
   * attribute. A form that the application connected itself is left alone.
   *
   * A form that the conversation cannot connect, such as one whose name is
   * taken, raises one `warning` event.
   *
   * With `false`, the conversation does not look for such forms.
   *
   * @defaultValue true
   */
  watch_forms?: boolean | undefined;
  /**
   * Whether `uiTools()` gives the four UI tools (`omnio_look`, `omnio_show`, `omnio_fill`, `omnio_act`): `true`
   * always, such as for a page whose forms appear only during the call; `false` never. By default, when the page
   * uses a form, an action or an item when the call starts.
   *
   * The tools of a call are fixed when it starts. A form, an action or an item that appears later, in a call that
   * started without the UI tools, raises one `warning` event: Omnio cannot see or use it. Pass `true` for such a page.
   */
  ui_tools?: boolean | undefined;
  /**
   * The app's own confirmation, such as a dialog that the user answers, before Omnio runs what is marked for
   * confirmation: an action with `confirm`, or a control with `data-omnio-confirm`. Return `false` to refuse: Omnio then
   * hears that the user declined.
   *
   * With it, the dialog is the only question: Omnio runs such an action at once, without asking by voice first, and
   * tells the user to confirm on screen. Without it, `confirm` is a rule for Omnio only: Omnio asks by voice, and passes
   * `confirmed: true` when it believes that the user said yes. Give it for anything that must not happen without the
   * user, such as a payment. See {@link OmnioConfirm}.
   */
  confirm_action?: OmnioConfirm | undefined;
  /**
   * The options of the region registry, {@link BrowserConversation.regions}:
   * the app-state name, the number of visible regions it lists, and its
   * waits.
   *
   * With `watch: false`, the conversation does not look for
   * `data-omnio="<label>"` in the page: only the regions that the
   * application adds count. `root` limits the search to one element.
   */
  regions?:
    | (ConversationRegionsOptions & {
        watch?: boolean | undefined;
        root?: Element | null | undefined;
        /**
         * How the `omnio_show` tool points out a region: an outline that the page styles with
         * `--omnio-highlight-outline`, only the `data-omnio-highlight` attribute, or a function of the page.
         * See {@link ConversationRegionHighlight}.
         *
         * @defaultValue `'outline'`
         */
        highlight?: ConversationRegionHighlight | undefined;
      })
    | undefined;
  /**
   * The permission resolver that the conversation checks before it asks the
   * browser for the microphone.
   *
   * If the resolver reports the permission as denied and as one that the
   * conversation cannot request, the conversation does not ask the browser,
   * and fails to open the microphone with an {@link AudioPermissionError}. If
   * the resolver reports the microphone as unavailable, the conversation does
   * not ask the browser, and fails to open the microphone with an
   * {@link AudioUnavailableError}.
   */
  permissions?: PermissionResolver | undefined;
};

/**
 * The options of {@link BrowserConversation.start}, which override the options
 * of the constructor.
 *
 * The `speaker_muted` option stays in effect after the conversation, as a call
 * of {@link BrowserConversation.setSpeakerMuted} does.
 */
export type BrowserConversationStartOptions = {
  microphone?: BrowserConversationMicrophone | undefined;
  speaker_muted?: boolean | undefined;
};

/** The options of {@link BrowserConversation.resume}. */
export type BrowserConversationResumeOptions = {
  /**
   * The id of the interaction to resume. Without it, the conversation resumes
   * the interaction of its latest connection that became ready.
   *
   * The application sets the field to resume an interaction of an earlier
   * conversation, such as one that it stored before the page reloaded, or one
   * that the user picked from a list.
   */
  interaction_id?: string | undefined;
  /**
   * The microphone setting, when the resume opens the audio anew: in the
   * `idle` and `ended` states. In the `idle` state, the conversation uses the
   * `microphone` option of the constructor without this option. In the
   * `ended` state, it opens the microphone again if the earlier conversation
   * had it open. In the `live` state, the microphone keeps running, and the
   * conversation ignores the option.
   */
  microphone?: BrowserConversationMicrophone | undefined;
};

/**
 * The snapshot of a {@link BrowserConversation}: the snapshot of its
 * {@link Conversation}, and the state of the browser audio.
 *
 * The snapshot is frozen. The conversation replaces it with a new object on
 * every change.
 */
export type BrowserConversationSnapshot<G extends InteractionClientGrant = InteractionClientGrant> =
  ConversationSnapshot & {
    /**
     * Whether the application has muted the microphone. While the microphone
     * is muted, the microphone source zeroes the samples and goes on streaming
     * them.
     */
    microphone_muted: boolean;
    /** Whether the player plays Omnio's audio silently. */
    speaker_muted: boolean;
    /**
     * The state of the microphone.
     *
     * - In the `on` state, the conversation has opened a microphone stream.
     * - In the `off` state, the conversation has no microphone stream. The
     *   conversation is text only, has not opened the microphone yet, or has
     *   released the microphone.
     * - In the `blocked` state, the conversation could not open the microphone.
     *   The conversation goes on by text, and `microphone_error` holds the error.
     *
     * Where the browser reports the microphone permission, the conversation
     * watches the permission. When the user grants the permission again, the
     * conversation opens the microphone again if the microphone is in the
     * `blocked` state, or if the browser has ended the track of the microphone,
     * as the browser does when the user revokes the permission.
     */
    microphone_status: 'on' | 'off' | 'blocked';
    /**
     * The error that kept the conversation from opening the microphone, while
     * `microphone_status` holds `'blocked'`, and `null` otherwise.
     */
    microphone_error: Error | null;
    /**
     * Whether the AudioContext is in the `running` state. The value is `false`
     * while the browser waits for a user gesture to start the audio, and while
     * the conversation holds no AudioContext.
     */
    audio_running: boolean;
    /**
     * Whether the connection works, or is interrupted and can still recover.
     * The value is `null` while the conversation has no connection that is
     * ready. See the `connection_health_change` event.
     */
    connection_health: InteractionConnectionHealth | null;
    /**
     * The grant that `get_grant` returned last in the current conversation,
     * including the fields that the backend added, or `null` before
     * `get_grant` has resolved.
     *
     * {@link BrowserConversation.start} resets the field to `null`. The
     * conversation sets the field when `get_grant` resolves. During a resume,
     * the field can therefore hold the grant of the next interaction while
     * `interaction_id` still holds the id of the previous one.
     */
    grant: G | null;
  };

/** The details of a chunk of the `microphone_audio` event of a {@link BrowserConversation}. */
export type BrowserConversationMicrophoneAudioInfo = {
  /**
   * The estimated time at which the AudioContext processed the first sample
   * of the chunk, by `performance.now()`, in milliseconds. The conversation
   * derives the time from the clock of the AudioContext, so the time does not
   * depend on when the main thread receives the chunk.
   */
  at: number;
  /**
   * The same time by `Date.now()`, in milliseconds. With the default `now`
   * option of the conversation, the transcript and the log use this clock.
   */
  wall_at: number;
  sample_rate: number;
  muted: boolean;
  /**
   * Whether the conversation sent the chunk, or holds the chunk to send it
   * when the connection is ready.
   */
  sent: boolean;
};

/** The details of a chunk of the `played_audio` event of a {@link BrowserConversation}. */
export type BrowserConversationPlayedAudioInfo = {
  /**
   * The estimated time at which the player handed the first sample of the
   * chunk to the output, by `performance.now()`, in milliseconds. The
   * conversation derives the time from the clock of the AudioContext, so the
   * time does not depend on when the main thread receives the chunk.
   */
  at: number;
  /**
   * The same time by `Date.now()`, in milliseconds. With the default `now`
   * option of the conversation, the transcript and the log use this clock.
   */
  wall_at: number;
  sample_rate: number;
  /** The output latency, in seconds. The chunk sounds this many seconds after `at`. */
  latency_s: number;
};

/** Converts a `performance.now()` time to the `Date.now()` clock. */
function toWallClock(at: number): number {
  return at + (Date.now() - performance.now());
}

/** The events of a {@link BrowserConversation}: the events of its {@link Conversation}, and the audio taps. */
export type BrowserConversationEvents = ConversationEvents & {
  /**
   * The conversation emits this event when `connection_health` changes: to
   * `'ok'` when a connection is ready, to `'interrupted'` when the connection
   * seems not to reach the server, back to `'ok'` when it works again, and to
   * `null` when the conversation ends or resumes.
   *
   * The event only reports. An interruption does not end the conversation, and
   * does not make it resume. If the connection is lost, the conversation then
   * ends with the cause `connection_lost`.
   *
   * - On the WebRTC transport, the connection is interrupted when the browser
   *   goes offline or the peer connection loses its path, and works again
   *   after an ICE restart, or when the path is back.
   * - On the WebSocket transport, the conversation infers an
   *   interruption: the browser goes offline or comes back online, or the
   *   connection takes no data for 2 seconds. After the browser goes offline or comes back online, the
   *   connection counts as working again only when the server sends a message.
   *   In a silent conversation, the server has nothing to send, so a
   *   connection that survived the outage still counts as interrupted.
   */
  connection_health_change: (update: {
    old_health: InteractionConnectionHealth | null;
    new_health: InteractionConnectionHealth | null;
  }) => void;
  /**
   * The conversation emits this event for every chunk of PCM that the
   * microphone source produces.
   *
   * The chunk holds the samples that the conversation passes to the session:
   * zeroes while the microphone is muted, and silence while the conversation
   * has no microphone stream. The microphone source starts when the server
   * sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready},
   * and stops when the conversation moves to the `stopping` or `ended` state.
   * In the `resuming` state, the conversation holds the chunk for the next
   * connection. `info.sent` is `false` for a chunk that the conversation could
   * neither send nor hold.
   *
   * On the WebRTC transport, the peer connection sends the microphone track,
   * and the conversation taps the same track at the input sample rate of the
   * interaction, from `interaction_ready` on. `info.sent` is then `true`. The
   * conversation runs the tap only while the event has a listener.
   */
  microphone_audio: (pcm: Int16Array, info: BrowserConversationMicrophoneAudioInfo) => void;
  /**
   * The conversation emits this event for every chunk of about 250
   * milliseconds of audio that the player hands to the output, silence
   * included.
   *
   * The samples are at the output sample rate of the interaction. The chunk
   * sounds `info.latency_s` seconds after `info.at`.
   *
   * On the WebRTC transport, the conversation taps the remote audio track,
   * which the `<audio>` element plays, as the browser decodes it. The
   * conversation runs the tap only while the event has a listener.
   */
  played_audio: (samples: Float32Array, info: BrowserConversationPlayedAudioInfo) => void;
  /**
   * The conversation emits this event when it connects a microphone stream to
   * the microphone source.
   *
   * `constraints` holds the constraints that the conversation passed to
   * `getUserMedia`: the microphone setting over the default constraints.
   * `settings` holds the settings that the browser applied to the audio track.
   */
  microphone_stream: (update: {
    stream: MediaStream;
    settings: MediaTrackSettings;
    constraints: MediaTrackConstraints;
  }) => void;
};

type LocalState<G extends InteractionClientGrant> = Pick<
  BrowserConversationSnapshot<G>,
  | 'microphone_muted'
  | 'speaker_muted'
  | 'microphone_status'
  | 'microphone_error'
  | 'audio_running'
  | 'connection_health'
  | 'grant'
>;

/**
 * The audio of one conversation: the AudioContext, the player and the
 * microphone source. The conversation releases the rig when the conversation
 * ends.
 */
type AudioRig = {
  context: AudioContext;
  ownsContext: boolean;
  player: AgentAudioPlayer;
  mic: PcmMicrophoneSource | null;
  /**
   * A microphone stream that the conversation opened before `interaction_ready`, for the microphone source to
   * take. On the WebRTC transport, the conversation keeps the stream here for the whole connection.
   */
  stream: MediaStream | null;
  /**
   * The clone of the microphone track that the WebRTC peer connection sends. Muting disables the clone, and
   * leaves the track of `stream` as it is, for a fallback to the microphone source.
   */
  rtcTrack: MediaStreamTrack | null;
  /** The element that plays the remote WebRTC track, created in the user gesture. `null` outside a document. */
  speaker: HTMLAudioElement | null;
  /** Reports a WebRTC connection as interrupted when the browser goes offline. */
  onOffline: () => void;
  /** Restarts ICE {@link ONLINE_SETTLE_MS} after the browser comes back online. */
  onOnline: () => void;
  /** The timer of the ICE restart after an `online` event. A later event starts the wait again. */
  onlineTimer: ReturnType<typeof setTimeout> | null;
  /** The remote WebRTC stream with Omnio's speech, for the `played_audio` tap. */
  remoteStream: MediaStream | null;
  /** On the WebRTC transport, the taps of the microphone track and the remote track for the audio events. */
  micTap: PcmMicrophoneSource | null;
  speakerTap: PcmMicrophoneSource | null;
  /** The output sample rate of the current connection. */
  outputRate: number | null;
  /**
   * The microphone permission of the browser, which the conversation watches so that it can open the
   * microphone again when the user grants the permission again. `null` until the browser reports it, and
   * where the browser cannot report it.
   */
  permission: PermissionStatus | null;
  /** Opens the microphone again when the permission changes to `granted`. */
  onPermissionChange: () => void;
  resume: ResumeAudioContextResult | null;
  onStateChange: () => void;
  /** Ends the hold of the worklet loads into the context, and its timer. */
  releaseWorklets: () => void;
};

/**
 * Returns the reason that the microphone source cannot record the input audio of an interaction, or `null` if
 * it can. The microphone source records mono `pcm_s16le`.
 */
function unsupportedInput(ready: InteractionReadyMessage): string | null {
  if (ready.input_format === 'pcm_s16le' && ready.input_sample_rate !== null && ready.input_num_channels === 1) {
    return null;
  }
  const channels = ready.input_num_channels === null ? '' : `, ${ready.input_num_channels} channel(s)`;
  return (
    `BrowserConversation records mono pcm_s16le audio, but the interaction takes ${ready.input_format}${channels}: ` +
    'create the interaction with the input_audio_format pcm_s16le and the input_num_channels 1'
  );
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/** Settles as `promise` does, or calls `onTimeout` and rejects with a `ConnectionError` after `ms` milliseconds. */
function within<T>(promise: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new ConnectionError('Timed out waiting for get_grant'));
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Settles as `promise` does, or rejects at once when `signal` aborts. The result of `promise` after the
 * abort is ignored.
 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.reject(new StateError('The interaction was stopped before it connected'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new StateError('The interaction was stopped before it connected'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(toError(error));
      }
    );
  });
}

function stopTracks(stream: MediaStream | null | undefined): void {
  stream?.getTracks().forEach((track) => track.stop());
}

function stopTrack(track: MediaStreamTrack | null | undefined): void {
  track?.stop();
}

/** Whether the grant offers the WebRTC transport, and the browser has WebRTC. */
function offersWebRtc(grant: InteractionClientGrant): boolean {
  return (
    typeof grant.webrtc_url === 'string' &&
    Array.isArray(grant.ice_servers) &&
    typeof (globalThis as { RTCPeerConnection?: unknown }).RTCPeerConnection === 'function'
  );
}

function checkGrant(grant: InteractionClientGrant): void {
  if (!grant || typeof grant.ws_url !== 'string' || typeof grant.temp_api_key !== 'string') {
    throw new TypeError('get_grant must return a grant with `ws_url` and `temp_api_key`');
  }
}

/**
 * A voice conversation with Omnio in the browser: a {@link Conversation} with
 * the microphone and the player wired in.
 *
 * The browser conversation records the microphone as PCM at the input sample
 * rate of the interaction, and plays Omnio's audio through an
 * {@link AgentAudioPlayer} in the same AudioContext, so that the browser can
 * cancel the echo of Omnio's audio. Like a {@link Conversation}, the browser
 * conversation reports the part of each output the user heard, runs the tool
 * handlers of `function` tools, batches the app state and keeps a transcript.
 * When the conversation ends, the browser conversation releases the
 * microphone, the player and the AudioContext.
 *
 * The browser conversation records mono `pcm_s16le` audio, and plays raw
 * audio. The interaction must take the
 * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#input_audio_format | input_audio_format}
 * `pcm_s16le` with one channel
 * ({@link https://docs.soniox.com/api-reference/interactions/create_interaction#input_num_channels | input_num_channels}),
 * and its
 * {@link https://docs.soniox.com/api-reference/interactions/create_interaction#output_audio_format | output_audio_format}
 * must be `pcm_s16le`, `pcm_f32le`, `mulaw` or `alaw`. `createGrant` of the
 * Node SDK uses these formats by default. The conversation checks the formats
 * when the server sends
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready}.
 * If the interaction takes other input audio, or produces an encoded output
 * format, the conversation ends with the cause `error` before it sends any
 * audio, and the promise of `start()` or `resume()` rejects with an
 * {@link AudioUnavailableError}.
 *
 * `subscribe` and `getSnapshot` are bound, so the application can pass them
 * to an external store, such as `useSyncExternalStore` of React.
 *
 * Only {@link BrowserConversation.start} and {@link BrowserConversation.resume}
 * reject. A failure while the conversation begins ends the conversation with
 * the cause `error`, and the `error` field of the snapshot then holds the
 * error, as for a conversation that fails later. The other methods do not
 * reject: `sendUserText`, `sendEvent` and `openMicrophone` resolve with
 * `false`, and `stop` and `stopAfterPlayback` resolve with the end of the
 * conversation. The application can therefore call them with `void`.
 *
 * When the user closes the tab or leaves the page, the conversation ends by
 * itself and tells the server, unless the application sets the
 * `stop_on_page_hide` option to `false`.
 *
 * The conversation does not resume by itself unless the application sets the
 * `resume_on_connection_lost` option. Without it, after the connection drops,
 * the conversation is in the `ended` state with the cause `connection_lost`,
 * and the application can call `resume()` to continue the conversation.
 *
 * `G` is the type of the grant that `get_grant` returns. With `G` set, the
 * application can read the fields that the backend adds from the `grant`
 * field of the snapshot without a cast.
 *
 * @example
 * ```typescript
 * const voice = client.realtime.conversation({
 *   get_grant: ({ initial_state, signal }) =>
 *     fetch('/api/voice', { method: 'POST', body: JSON.stringify({ initial_state }), signal }).then((r) => r.json()),
 *   tool_handlers: {
 *     end_session: (_args, call) => { call.stopAfterPlayback(); return 'ok'; },
 *   },
 * });
 * button.onclick = () => void voice.start(); // in the click handler: start() creates the AudioContext
 * voice.setAppState('page', { id: 'prices', label: 'Price list' });
 * voice.subscribe(() => render(voice.getSnapshot()));
 * ```
 */
export class BrowserConversation<
  G extends InteractionClientGrant = InteractionClientGrant,
> extends TypedEmitter<BrowserConversationEvents> {
  /**
   * The event that receives the errors that listeners throw. An error that a
   * listener throws does not end the conversation. The conversation reports
   * the error as a `warning` event.
   */
  protected override readonly errorEvent = 'warning';
  /**
   * The underlying {@link Conversation}, for advanced use.
   *
   * The `session` property of the controller holds the session of the current
   * connection, for the raw protocol. The application must begin and resume
   * conversations with {@link BrowserConversation.start} and
   * {@link BrowserConversation.resume}, and not with the methods of the
   * controller. The methods of the controller do not open the microphone, set
   * up the audio or get a grant.
   */
  readonly controller: Conversation;

  private readonly options: BrowserConversationOptions<G>;
  private rig: AudioRig | null = null;
  /**
   * A counter that every call of `start()`, `resume()` and `dispose()`
   * increments. Work of an earlier call checks the counter, and stops when the
   * counter has changed.
   */
  private run = 0;
  /** The microphone setting that `resume()` uses when it rebuilds the audio of an ended conversation. */
  private wantMicrophone: BrowserConversationMicrophone = false;
  /**
   * The automatic resume after a dropped connection, with the `resume_on_connection_lost` option: the run
   * of the current attempt, and the attempts left after it. `null` while the conversation is not resuming
   * by itself.
   */
  private autoResume: { run: number; left: number } | null = null;
  /** Aborts the pending connect of the current run: its resume delay and its `get_grant`. */
  private connectAbort: AbortController | null = null;
  /** Stops the watch of the current connection, on the WebSocket transport. */
  private unwatch: (() => void) | null = null;
  /**
   * The microphone audio that the conversation recorded before `interaction_ready`, with the
   * `record_before_ready` option, or `null` when the conversation sends the audio as it records it.
   */
  private earlyAudio: { at: number; chunk: ArrayBuffer }[] | null = null;
  private local: LocalState<G>;
  private snapshot: BrowserConversationSnapshot<G>;
  private readonly snapshotListeners = new Set<() => void>();
  /** The constraints that the conversation passed to `getUserMedia` for each microphone stream. */
  private readonly askedConstraints = new WeakMap<MediaStream, MediaTrackConstraints>();
  /** The tool handlers of the application. */
  private userToolHandlers: ConversationToolHandlers;
  /** The forms that {@link BrowserConversation.connectForm} connected, by name. */
  private readonly connectedForms = new Map<string, ConversationForm>();
  /** The forms of {@link BrowserConversation.form}, by name. */
  private readonly voiceForms = new Map<string, OmnioForm>();
  /** The names of the UI tools that the last call got, or null before the first call. */
  private sentTools: Set<string> | null = null;
  private readonly warned = new Set<string>();
  private actionsRig: OmnioActions | null = null;
  /** The forms that the conversation connected for `data-omnio-form`, while it watches the page. */
  private readonly watchedForms = new Set<ConversationForm>();
  private readonly refusedForms = new WeakSet<Element>();
  private formWatch: { observer: MutationObserver; timer: ReturnType<typeof setTimeout> | null } | null = null;
  /** The trackers that {@link BrowserConversation.trackSelection} started, by app-state name. */
  private readonly selectionTrackers = new Map<string, ConversationSelection>();
  /** The region registry and its web adapter, from the first use of `regions`. */
  private regionRig: { registry: ConversationRegions; dom: DomRegions | null; unfollow: () => void } | null = null;

  constructor(options: BrowserConversationOptions<G>) {
    super();
    if (typeof options?.get_grant !== 'function')
      throw new TypeError('BrowserConversation needs a `get_grant` function');
    this.options = options;
    const {
      get_grant: _getGrant,
      microphone: _microphone,
      microphone_fallback: _onUnavailable,
      speaker_muted: _speakerMuted,
      audio_context: _audioContext,
      player: _player,
      pcm_microphone: _pcmMicrophone,
      session_options: _sessionOptions,
      permissions: _permissions,
      record_before_ready: recordBeforeReady,
      webrtc: _webrtc,
      resume_on_connection_lost: autoResume,
      stop_on_page_hide: _stopOnPageHide,
      watch_forms: _watchForms,
      regions: _regions,
      ...controllerOptions
    } = options;
    if (autoResume !== undefined) {
      const { attempts, delay_ms } = autoResume ?? {};
      if (attempts !== undefined && (typeof attempts !== 'number' || !Number.isInteger(attempts) || attempts < 1)) {
        throw new TypeError('`resume_on_connection_lost.attempts` must be a positive integer');
      }
      if (delay_ms !== undefined && (typeof delay_ms !== 'number' || !Number.isFinite(delay_ms) || delay_ms < 0)) {
        throw new TypeError('`resume_on_connection_lost.delay_ms` must be a non-negative number, in milliseconds');
      }
    }
    if (recordBeforeReady !== undefined) {
      const rate = recordBeforeReady?.input_sample_rate;
      if (typeof rate !== 'number' || !Number.isInteger(rate) || rate <= 0) {
        throw new TypeError('`record_before_ready.input_sample_rate` must be a positive integer, in Hz');
      }
    }
    this.userToolHandlers = controllerOptions.tool_handlers ?? {};
    this.controller = new Conversation({
      ...controllerOptions,
      tool_handlers: (name) => this.lookupToolHandler(name),
      playback: this.createSink(),
    });
    this.local = {
      microphone_muted: false,
      speaker_muted: options.speaker_muted ?? false,
      microphone_status: 'off',
      microphone_error: null,
      audio_running: false,
      connection_health: null,
      grant: null,
    };
    this.snapshot = this.compose();

    this.controller.on('status_change', (update) => this.onStatus(update.new_status, update.old_status));
    this.controller.on('ready', (ready) => {
      this.autoResume = null;
      this.sendEarlyAudio(ready);
      this.startTaps();
      this.setHealth('ok');
      this.startWatch();
    });
    this.controller.subscribe(() => this.publish());
    this.forwardControllerEvents();
  }

  /**
   * Registers a listener for changes of the snapshot. The conversation calls
   * the listener synchronously after each change.
   *
   * @returns A function that removes the listener.
   */
  override on<E extends keyof BrowserConversationEvents>(event: E, handler: BrowserConversationEvents[E]): this {
    super.on(event, handler);
    if (event === 'microphone_audio' || event === 'played_audio') this.updateTaps();
    return this;
  }

  override off<E extends keyof BrowserConversationEvents>(event: E, handler: BrowserConversationEvents[E]): this {
    super.off(event, handler);
    if (event === 'microphone_audio' || event === 'played_audio') this.updateTaps();
    return this;
  }

  override removeAllListeners(event?: keyof BrowserConversationEvents): void {
    super.removeAllListeners(event);
    this.updateTaps();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  };

  /**
   * Returns the current snapshot. The conversation replaces the snapshot with
   * a new frozen object on every change, and keeps the same object otherwise.
   */
  readonly getSnapshot = (): BrowserConversationSnapshot<G> => this.snapshot;

  /** The app state manager. The app state outlives connections and conversations. */
  get appState(): ConversationAppStateManager {
    return this.controller.appState;
  }

  /** The message log. The log stays empty unless the application sets the `log` option. */
  get log(): ConversationLogStore {
    return this.controller.log;
  }

  /** The grant that `get_grant` returned last in the current conversation. See {@link BrowserConversationSnapshot.grant}. */
  get grant(): G | null {
    return this.local.grant;
  }

  /**
   * The tool handlers of `function` tools. The conversation looks up the tool
   * handler when the server sends a
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#tool_call | tool_call},
   * so the application can replace the tool handlers at any time.
   *
   * While a form is connected (see {@link BrowserConversation.connectForm}),
   * the conversation answers the `omnio_fill` tool itself, unless these
   * handlers have a handler of that name.
   */
  get toolHandlers(): ConversationToolHandlers {
    return this.userToolHandlers;
  }

  set toolHandlers(handlers: ConversationToolHandlers) {
    this.userToolHandlers = handlers;
  }

  /** The forms that {@link BrowserConversation.connectForm} connected, by name. */
  get forms(): ReadonlyMap<string, ConversationForm> {
    return this.connectedForms;
  }

  /**
   * Lets Omnio see and fill a form of the page.
   *
   * The conversation keeps the app state `form.<name>` up to date with the
   * fields of the form, and answers the
   * {@link https://docs.soniox.com/omnio/tools | function tool}
   * `omnio_fill`, which the backend adds to the interaction with
   * `omnioFillTool`. The form needs no change: the conversation reads the
   * native controls and the usual ARIA widgets of any framework and UI kit,
   * and fills them as a user would, so the form library sees each fill as
   * input, with its own validation. See {@link ConversationForm}.
   *
   * Omnio sees the validation message of each field, in the app state and in
   * the result of each fill. The conversation reads it from the page; the
   * `errors` option reads it from the form library instead, such as
   * `() => formState.errors` of React Hook Form.
   *
   * The form stays connected across `start()`, `stop()` and `resume()`, until
   * the application calls `disconnect()` on it. A form whose element leaves
   * the page should be disconnected.
   *
   * A form that needs no options can skip this call: with
   * `data-omnio-form="<name>"` on its element, the conversation connects it
   * by itself (see the `watch_forms` option).
   *
   * @param root - The `<form>` element, or any element that holds the fields.
   * @param options - The name of the form, overrides of fields, and fields
   * that are not in the DOM.
   * @returns The connected form.
   * @throws {TypeError} If a form of the same name is already connected.
   *
   * @example
   * ```typescript
   * const form = voice.connectForm(document.querySelector('form')!, {
   *   name: 'signup',
   *   fields: { country: { options: ['Germany', 'Slovenia'] } }, // a custom select that shows its options only when open
   * });
   * // Later, when the form goes away:
   * form.disconnect();
   * ```
   */
  connectForm(root: HTMLElement, options: ConversationFormOptions = {}): ConversationForm {
    if (!root || typeof root.querySelectorAll !== 'function') throw new TypeError('connectForm needs an element');
    const form = new ConversationForm(root, options, {
      setAppState: (name, content) => this.setAppState(name, content),
      detach: (detached) => {
        if (this.connectedForms.get(detached.name) === detached) this.connectedForms.delete(detached.name);
      },
      reserve: (name) => {
        if (this.connectedForms.has(name)) throw new TypeError(`A form named "${name}" is already connected`);
      },
      addRegion: typeof document === 'undefined' ? undefined : (element, options) => this.addRegion(element, options),
    });
    this.connectedForms.set(form.name, form);
    this.checkUiTools(`The form "${form.name}"`);
    return form;
  }

  /**
   * Lets Omnio see the text that the user selects on the page, so that the
   * user can select a paragraph, a number or a term and say "explain this".
   *
   * The conversation keeps the app state `selection` up to date with the
   * selected text, the label of its field or the name of its part of the
   * page, and the text around a short selection. See
   * {@link ConversationSelection}. The tracker follows selections in the page,
   * in inputs and text areas, and in rich text editors. It keeps a selection
   * for `hold_ms` (10 seconds) after the user clears it, because a click or
   * a tap on the talk button can clear the selection. It skips passwords, payment card
   * fields, one-time codes and the elements with `data-omnio="off"`.
   *
   * The tracker runs across `start()`, `stop()` and `resume()`, until the
   * application calls `stop()` on it. A selection that the user makes before
   * the conversation starts goes to Omnio with the first connection.
   *
   * The selected text goes to Omnio, so track the selection only on pages
   * where that is expected, or limit it with the `root` option.
   *
   * @param options - The app-state name, the element to watch, the waits and
   * the size of the text.
   * @returns The tracker.
   * @throws {TypeError} If a tracker with the same app-state name already runs.
   *
   * @example
   * ```typescript
   * const selection = voice.trackSelection({ root: document.querySelector('main') });
   * // Later, when the page no longer wants it:
   * selection.stop();
   * ```
   */
  trackSelection(options: ConversationSelectionOptions = {}): ConversationSelection {
    const tracker = new ConversationSelection(options, {
      setAppState: (name, content) => this.setAppState(name, content),
      detach: (tracker) => {
        if (this.selectionTrackers.get(tracker.name) === tracker) this.selectionTrackers.delete(tracker.name);
      },
      reserve: (name) => {
        if (this.selectionTrackers.has(name)) throw new TypeError(`A selection tracker for "${name}" already runs`);
      },
      regionOf: (node) => this.regionRig?.dom?.regionInfo(node) ?? null,
    });
    this.selectionTrackers.set(tracker.name, tracker);
    return tracker;
  }

  /**
   * Adds a form that Omnio fills, from its schema (see `defineForm`). Omnio sees its status in the app state
   * `form.<name>` (what is open, how much is filled, what is needed in the order on screen, the values of the open
   * group, the problems, and the fields the user typed), looks at its fields with `omnio_look`, and fills every
   * field that the user gave in one `omnio_fill` call, with the rules of the schema: the checks of each field, the
   * values the user typed, the items of a repeating group that hold someone else.
   *
   * The values stay where the app keeps them: pass `bind` with `get`, `set` and `subscribe` of the app's store or
   * form library. Without `bind`, the form holds the values itself (see `useOmnioForm` of `@soniox/react`).
   *
   * Works without the DOM: on any platform and for fields that are not on screen, such as the other steps of a
   * wizard. The form stays until `stop()`.
   *
   * @throws {TypeError} If the schema is invalid, or a form of the same name exists.
   *
   * @example
   * ```typescript
   * const form = voice.form(claimSchema, {
   *   bind: { get: () => store.claim, set: (patch, { by }) => store.update(patch, by), subscribe: store.subscribe },
   * });
   * form.onFill(({ fields, by }) => by === 'omnio' && flash(fields));
   * ```
   */
  form(schema: OmnioFormSchema, options: OmnioFormOptions = {}): OmnioForm {
    if (this.voiceForms.has(schema?.name)) throw new TypeError(`A form named "${schema.name}" already exists`);
    const form = new OmnioForm(schema, options, {
      setAppState: (name, content) => this.setAppState(name, content),
    });
    const stop = form.stop.bind(form);
    form.stop = () => {
      stop();
      if (this.voiceForms.get(form.name) === form) this.voiceForms.delete(form.name);
    };
    this.voiceForms.set(form.name, form);
    this.checkUiTools(`The form "${form.name}"`);
    return form;
  }

  /** The forms of {@link BrowserConversation.form}, by name. */
  get omnioForms(): ReadonlyMap<string, OmnioForm> {
    return this.voiceForms;
  }

  /**
   * Adds an action that the user and Omnio both run, with one `run` function: a tap calls `action.run(args)`, which
   * tells Omnio with a user event; Omnio runs it with `omnio_act`, with its arguments in `args`. See `OmnioActions`.
   *
   * @example
   * ```typescript
   * const addToCart = voice.action({
   *   name: 'add_to_cart',
   *   description: 'Add a dish to the order.',
   *   params: { dish: { type: 'string' }, quantity: { type: 'integer' } },
   *   required: ['dish'],
   *   run: ({ dish, quantity }) => cart.add(dish, quantity ?? 1),
   *   tap_event: ({ dish }) => `The user added ${dish}`,
   * });
   * button.onclick = () => addToCart.run({ dish: 'Pizza' });
   * ```
   */
  action<A extends Record<string, unknown> = Record<string, unknown>, R = unknown>(
    def: OmnioActionDef<A, R>
  ): OmnioAction<A, R> {
    const action = this.actionsOf().define(def);
    this.checkUiTools(`The action "${def.name}"`);
    return action;
  }

  /** The actions of {@link BrowserConversation.action}. */
  get actions(): OmnioActions {
    return this.actionsOf();
  }

  /**
   * Whether Omnio is running an action now: an action of {@link BrowserConversation.action}, or a press of a
   * control with `omnio_act`. Code that a click triggers can check it, such as to skip the user event of a tap that was
   * Omnio's.
   */
  isOmnioAction(): boolean {
    return this.actionsRig?.acting ?? false;
  }

  /**
   * The UI tools of the page: the four fixed tools `omnio_look`, `omnio_show`, `omnio_fill` and `omnio_act`. They are
   * the same for every page, whatever its forms, actions and items: the page answers them from what it shows at the moment of the call, so the UI can be of
   * any size and change during the call.
   *
   * The conversation passes them to `get_grant` as `ui_tools`, and the backend adds them to the `tools` of the
   * interaction. A page that uses no form, action or item gets none of the four, unless the option `ui_tools` says so.
   */
  uiTools(): InteractionTool[] {
    return this.usesUi() ? [...omnioUiTools] : [];
  }

  /** The UI tools for the grant of a call, remembered so that UI that appears later can be checked against them. */
  private sendUiTools(): InteractionTool[] {
    const tools = this.uiTools();
    this.sentTools = new Set(tools.map((t) => (t as { name?: string }).name ?? ''));
    return tools;
  }

  /**
   * Warns once when a form, an action or an item appears in a call that started without the four UI tools: Omnio
   * cannot see or use it. A page whose UI appears only during the call passes the option `ui_tools: true`.
   */
  private checkUiTools(what: string): void {
    if (this.sentTools === null || this.sentTools.has('omnio_look')) return;
    this.warnOnce(
      'ui_tools',
      `${what} appeared after the call started without the UI tools: Omnio cannot see or use it. For a page whose ` +
        'forms, actions or items appear only during the call, pass the option ui_tools: true to the conversation.'
    );
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.emit('warning', new Error(message));
  }

  /** Whether the page uses forms, actions or items, for the four UI tools; see the option `ui_tools`. */
  private usesUi(): boolean {
    if (this.options.ui_tools !== undefined) return this.options.ui_tools;
    if (this.voiceForms.size > 0 || this.connectedForms.size > 0 || (this.actionsRig?.names().length ?? 0) > 0) {
      return true;
    }
    if (this.options.regions || (this.regionRig?.registry.size ?? 0) > 0) return true;
    const doc = typeof document === 'undefined' ? null : document;
    const marked =
      (this.options.watch_forms !== false ? '[data-omnio-form],' : '') +
      '[data-omnio-action],[data-omnio]:not([data-omnio="off"])';
    return doc?.querySelector(marked) != null;
  }

  private actionsOf(): OmnioActions {
    if (!this.actionsRig) {
      this.actionsRig = new OmnioActions({
        setAppState: (name, content) => this.setAppState(name, content),
        sendEvent: (source, content) => {
          void this.sendEvent(source, content);
        },
        confirm: this.options.confirm_action,
      });
    }
    return this.actionsRig;
  }

  private formFor(name: unknown): OmnioForm {
    if (typeof name === 'string' && name) {
      const form = this.voiceForms.get(name.replace(/^form\./, ''));
      if (form) return form;
    }
    if (this.voiceForms.size === 1) return this.voiceForms.values().next().value as OmnioForm;
    throw new InteractionToolError(`Name the form: ${Array.from(this.voiceForms.keys()).join(', ')}.`);
  }

  /**
   * The region registry: the parts of the page that Omnio can name, such as
   * "Pricing" or "Pro plan card", so that Omnio knows what the user looks
   * at and what "this" means. See {@link ConversationRegions}.
   *
   * The conversation keeps the app state `view` up to date with the
   * regions on the screen, the one that holds the focus, the one that the
   * user pressed last and the one on which the mouse rests, and the region
   * that "this" most likely means. When the user starts to speak, the
   * conversation fixes that region for the utterance, so that a scroll or a
   * move to the talk button does not change it.
   *
   * The page marks its regions with `data-omnio="<label>"`, and optionally
   * `data-omnio-id` and `data-omnio-description`. From the first `start()` or
   * `resume()` until `dispose()`, the conversation finds them, and follows
   * the ones that appear and go (see the `regions` option). The application
   * can add an element with {@link BrowserConversation.addRegion}, or a
   * region without an element, such as one drawn on a canvas, with
   * `regions.set()`, and set the page or route with `regions.setPlace()`.
   *
   * Actions are the controls that Omnio may press: `data-omnio-action` on a
   * button or a link (its value, or its text, is the label), and
   * `data-omnio-confirm` on one that Omnio must confirm with the user first.
   * The app state lists the actions on the screen under `actions`. Only
   * actions can be pressed, and the `confirm_action` option lets the
   * application ask the user in a dialog of its own before Omnio presses one
   * with `data-omnio-confirm`.
   *
   * A form is a region too, and each of its fields, with the ids `<form>`
   * and `<form>.<field>`; the values stay in the app state `form.<name>`.
   *
   * Omnio sees the regions with `omnio_look`, shows them and points them out
   * with `omnio_show` (which also focuses a field, and opens a place of
   * `regions.setNavigation()` through the app's router), and presses actions
   * with `omnio_act`: the four tools of `uiTools()`. The conversation answers
   * them, unless the tool handlers have a handler of that name.
   *
   * Mark the talk button with `data-omnio="off"`: a press there then does
   * not count as pointing at its region.
   *
   * @example
   * ```html
   * <section data-omnio="Pricing">
   *   <div data-omnio="Pro plan card" data-omnio-description="€29 a month">…</div>
   * </section>
   * ```
   * ```typescript
   * voice.regions.setPlace('Checkout');
   * voice.regions.set('map-pin-42', { label: 'Pin: Ljubljana office', visible: 1 }); // a region on a canvas
   * ```
   */
  get regions(): ConversationRegions {
    return this.regionRigOf().registry;
  }

  /**
   * Adds an element of the page as a region, as `data-omnio="<label>"`
   * does, for a component that knows its label, such as `<OmnioRegion>` of
   * `@soniox/react`. See {@link BrowserConversation.regions}.
   *
   * @returns The region, to change or remove it.
   * @throws {TypeError} If the element or the label is missing, or the page has no document.
   */
  addRegion(element: Element, options: ConversationRegionOptions): ConversationRegionHandle {
    const dom = this.regionRigOf().dom;
    if (!dom) throw new TypeError('addRegion needs a document');
    return dom.add(element, options);
  }

  private regionRigOf(): { registry: ConversationRegions; dom: DomRegions | null; unfollow: () => void } {
    if (this.regionRig) return this.regionRig;
    const { watch: _watch, root: _root, highlight, ...options } = this.options.regions ?? {};
    const registry = new ConversationRegions(options, {
      setAppState: (name, content) => {
        if (content !== null && registry.size > 0) this.checkUiTools('An item of the screen');
        this.setAppState(name, content);
      },
      flush: () => this.appState.flush(),
      confirm: this.options.confirm_action,
      stopped: () => {
        const rig = this.regionRig;
        if (rig?.registry !== registry) return;
        this.regionRig = null;
        rig.unfollow();
        rig.dom?.stop();
      },
    });
    const doc = this.options.regions?.root?.ownerDocument ?? (typeof document === 'undefined' ? null : document);
    const dom = doc ? new DomRegions(registry, doc, highlight) : null;
    this.regionRig = { registry, dom, unfollow: followUtterances(registry, this.controller) };
    return this.regionRig;
  }

  /** Starts to find the regions with `data-omnio`, unless the `regions.watch` option is `false`. */
  private watchRegions(): void {
    if (this.options.regions?.watch === false || typeof document === 'undefined') return;
    const root = this.options.regions?.root ?? undefined;
    this.regionRigOf().dom?.watch(root ?? undefined);
  }

  /** Starts to connect the forms with `data-omnio-form`, unless the `watch_forms` option is `false`. */
  private watchForms(): void {
    if (this.formWatch || this.options.watch_forms === false || typeof document === 'undefined') return;
    const Observer = globalThis.MutationObserver;
    if (typeof Observer !== 'function') return;
    const watch = {
      observer: new Observer(() => {
        if (watch.timer !== null) return;
        watch.timer = setTimeout(() => {
          watch.timer = null;
          this.syncWatchedForms();
        }, 100);
      }),
      timer: null as ReturnType<typeof setTimeout> | null,
    };
    watch.observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-omnio-form'],
    });
    this.formWatch = watch;
    this.syncWatchedForms();
  }

  private unwatchForms(): void {
    const watch = this.formWatch;
    if (!watch) return;
    this.formWatch = null;
    watch.observer.disconnect();
    if (watch.timer !== null) clearTimeout(watch.timer);
    for (const form of this.watchedForms) form.disconnect();
    this.watchedForms.clear();
  }

  /** Connects the forms with `data-omnio-form` that are not connected yet, and disconnects those that went away. */
  private syncWatchedForms(): void {
    if (!this.formWatch) return;
    for (const form of this.watchedForms) {
      if (!form.root.isConnected || !form.root.hasAttribute('data-omnio-form') || !form.isConnected) {
        form.disconnect();
        this.watchedForms.delete(form);
      }
    }
    const roots = new Set<Element>([...this.connectedForms.values()].map((form) => form.root));
    for (const root of Array.from(document.querySelectorAll<HTMLElement>('[data-omnio-form]'))) {
      if (roots.has(root)) continue;
      const name = root.dataset['omnioForm'] || undefined;
      try {
        this.watchedForms.add(this.connectForm(root, { name }));
      } catch (error) {
        // A name that is taken or invalid: the form stays out, with one warning.
        if (this.refusedForms.has(root)) continue;
        this.refusedForms.add(root);
        this.emit('warning', toError(error));
      }
    }
  }

  /** The handlers of the four fixed UI tools: look, show, fill and act. */
  private fixedToolHandler(name: string): ConversationToolHandler | undefined {
    type Args = Record<string, unknown>;
    switch (name) {
      case omnioLookTool.name:
        return (args) => this.look(args as Args);
      case omnioShowTool.name:
        return (args) => this.showFor(args as Args);
      case omnioFillTool.name:
        return (args) => this.fillFor(args as Args);
      case omnioActTool.name:
        return (args) => this.actFor(args as Args);
      default:
        return undefined;
    }
  }

  /** `omnio_look`: an overview, or a form, a group, an action, an item or a place. */
  private async look(args: Record<string, unknown>): Promise<unknown> {
    const target = this.formTarget(typeof args.target === 'string' ? args.target.trim() : '');
    const page = args.page === undefined || args.page === null ? 1 : Number(args.page);
    if (!Number.isInteger(page) || page < 1) {
      throw new InteractionToolError(`page is a whole number from 1, not ${JSON.stringify(args.page)}.`);
    }
    const regions = this.regionRig?.registry;
    if (!target) {
      const forms: Record<string, string> = {};
      for (const form of this.voiceForms.values()) {
        const look = form.look();
        forms[form.name] = [look.label, `${look.filled} filled`, look.open && `open: ${look.open}`, look.can_fill]
          .filter(Boolean)
          .join(' · ');
      }
      for (const name of this.connectedForms.keys()) forms[name] ??= 'a form on the page';
      const view = regions?.current;
      return {
        ...(view?.place && { place: view.place }),
        ...(regions &&
          regions.places().length > 0 && {
            places: Object.fromEntries(regions.places().map((r) => [r.id, r.label])),
          }),
        ...(Object.keys(forms).length > 0 && { forms }),
        ...(this.actionsRig && this.actionsRig.names().length > 0 && { actions: this.actionsRig.names() }),
        ...(view?.this && { this: view.this }),
        ...(regions && regions.size > 0 && { items: regions.topItems() }),
      };
    }
    const [head, ...rest] = target.split('.');
    const form = this.voiceForms.get(head as string);
    if (form) {
      const inner = rest.join('.');
      // "travelers.1.nationality" names a field of the form "travelers" whose list is "travelers" too.
      const line = inner ? (form.lookField(inner) ?? form.lookField(target)) : null;
      if (line) return { field: target, is: line };
      return form.look(inner || undefined, page);
    }
    // A field by its own name, such as "make".
    for (const f of this.voiceForms.values()) {
      const line = f.lookField(target);
      if (line) return { field: `${f.name}.${target}`, is: line };
    }
    if (this.actionsRig?.has(target)) return this.actionsRig.describe(target);
    if (regions?.isPlace(target) && !regions.get(target)) {
      const route = regions.places().find((r) => r.id === target || r.label.toLowerCase() === target.toLowerCase());
      return { place: route?.id, label: route?.label, ...(route?.description && { description: route.description }) };
    }
    const domField = this.connectedForms.get(head as string);
    if (domField && rest.length > 0) {
      const name = rest.join('.');
      const field = domField.fields.find((f) => f.name === name || f.label.toLowerCase() === name.toLowerCase());
      if (!field) throw new InteractionToolError(`The form "${head}" has no field "${name}".`);
      if (field.secret) {
        return {
          field: `${head}.${field.name}`,
          label: field.label,
          type: field.type,
          secret: 'the user types it; you never see or fill it',
          filled: field.filled === true,
          ...(field.error && { problem: field.error }),
        };
      }
      const options = await domField.optionsOf(field.name);
      return {
        field: `${head}.${field.name}`,
        label: field.label,
        type: field.type,
        ...(options.length > 0
          ? { options }
          : (field.type === 'combobox' || field.type === 'select') && {
              options:
                'none shown: they load as the user types. Fill in what the user said; the result tells the match.',
            }),
        ...(field.value !== undefined && field.value !== '' && { value: field.value }),
        ...(field.error && { problem: field.error }),
      };
    }
    const dom = this.connectedForms.get(target);
    if (dom) {
      dom.refresh(); // the DOM can have changed a moment ago, such as a step of a wizard
      const fields = dom.fields;
      const start = (Math.max(1, page) - 1) * 40;
      return {
        form: dom.name,
        fields: Object.fromEntries(
          fields.slice(start, start + 40).map((f) => [
            f.name,
            (f.secret
              ? [
                  f.label,
                  `${f.type} · secret: the user types it`,
                  f.required && 'required',
                  f.filled ? 'filled' : 'empty',
                  f.error && `problem: ${f.error}`,
                ]
              : [
                  f.label,
                  f.type === 'combobox' || (f.type === 'select' && !f.options?.length)
                    ? `${f.type} · options: omnio_look "${dom.name}.${f.name}"`
                    : f.options
                      ? f.options
                          .filter((o) => o.value !== '' || o.label.trim() !== '')
                          .map((o) => (o.label && o.label !== o.value ? o.label : o.value))
                          .join('|')
                      : f.type,
                  f.required && 'required',
                  f.value !== undefined && f.value !== '' && `= ${JSON.stringify(f.value)}`,
                  f.typed_by_user && 'typed by the user',
                  f.error && `problem: ${f.error}`,
                  f.description,
                ]
            )
              .filter(Boolean)
              .join(' · '),
          ])
        ),
        ...(fields.length > start + 40 && { more: `page ${page + 1}` }),
      };
    }
    if (regions) return regions.lookAt(target, page);
    throw new InteractionToolError(
      `Nothing named "${target}" is on screen. omnio_look without a target lists what is.`
    );
  }

  /**
   * The names the model tries for a form, as the app state and our own words call it: "form.claim" (the app-state
   * name) is "claim", and "form" alone, or "form.<group>", is the one form open.
   */
  private formTarget(target: string): string {
    const names = [...this.voiceForms.keys(), ...this.connectedForms.keys()];
    if (target.startsWith('form.')) {
      const rest = target.slice(5);
      if (names.some((n) => rest === n || rest.startsWith(`${n}.`))) return rest;
      if (names.length === 1) return rest === 'group' ? (names[0] as string) : `${names[0]}.${rest}`;
    }
    if (target === 'form' && names.length === 1) return names[0] as string;
    return target;
  }

  /** The value of each form field among the targets of a show, so that Omnio sees what it points at. */
  private withValues(result: unknown): unknown {
    const add = (t: unknown) => {
      const item = t as { state?: string; key?: string; is?: string } | null;
      if (!item?.state?.startsWith('form.') || !item.key) return;
      const line = this.voiceForms.get(item.state.slice(5))?.lookField(item.key);
      if (line) item.is = line;
    };
    const r = result as { target?: unknown; targets?: unknown[] } | null;
    if (r && typeof r === 'object') {
      add(r.target);
      r.targets?.forEach(add);
    }
    return result;
  }

  /**
   * `omnio_show`: `target` is a place to go to, `targets` the items to show (and with `point`, point out); `focus`
   * makes one item ready for typing. Forgiving where it does no harm: an item in `target` is shown, and a place alone in
   * `targets` is opened.
   */
  private async showFor(args: Record<string, unknown>): Promise<unknown> {
    const regions = this.regions;
    const target = typeof args.target === 'string' && args.target.trim() ? args.target.trim() : undefined;
    const list =
      typeof args.targets === 'string'
        ? [args.targets]
        : Array.isArray(args.targets)
          ? args.targets.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim())
          : [];
    if (target && list.length > 0) {
      throw new InteractionToolError(
        'Use either target (a place to go to) or targets (a list of item IDs to show), not both.'
      );
    }
    if (!target && list.length === 0) {
      throw new InteractionToolError(
        'Give target (a place ID) or targets (a list of item IDs, such as ["claim.make"]).'
      );
    }
    const place = (id: string) => regions.isPlace(id) && !regions.get(id);
    // A place: point and focus have nothing to do there.
    if (target && place(target)) return regions.navigate({ to: target });
    if (!target && list.length === 1 && place(list[0] as string)) return regions.navigate({ to: list[0] });
    const items = [...new Set(target ? [target] : list)];
    const point = args.point === true || args.point === 'true';
    if (args.focus === true || args.focus === 'true') {
      if (items.length > 1) throw new InteractionToolError('focus takes one item: show the others without it.');
      return this.withValues(await regions.act('focus', { targets: items }));
    }
    const shown = items.slice(0, MAX_SHOW_TARGETS);
    const result = (await regions.act('show', { targets: shown, point })) as Record<string, unknown>;
    const rest = items.slice(MAX_SHOW_TARGETS);
    if (rest.length > 0) {
      result.not_shown = {
        ...(result.not_shown as Record<string, string> | undefined),
        ...Object.fromEntries(
          rest.map((id) => [id, `only ${MAX_SHOW_TARGETS} items at once: show it in another call`])
        ),
      };
    }
    return this.withValues(result);
  }

  /** `omnio_fill`: values of a form, a letter fix, or an undo: exactly one of them. */
  private async fillFor(raw: Record<string, unknown>): Promise<unknown> {
    const args = fillCall(raw);
    const target = typeof args.target === 'string' ? this.formTarget(args.target).split('.')[0] : undefined;
    const form =
      this.voiceForms.size > 0 && (target === undefined || this.voiceForms.has(target)) ? this.formFor(target) : null;
    if (!form) {
      // A form of the page that the conversation fills through the DOM: one field at a time.
      const names = [...this.connectedForms.keys()];
      const domForm =
        target !== undefined
          ? (this.connectedForms.get(target) ??
            [...this.connectedForms.values()].find((f) => f.name.toLowerCase() === target.toLowerCase()))
          : names.length === 1
            ? this.connectedForms.get(names[0] as string)
            : undefined;
      if (!domForm) {
        if (names.length === 0)
          throw new InteractionToolError(target ? `No form "${target}" is open.` : 'No form is open.');
        throw new InteractionToolError(
          target !== undefined
            ? `No form "${target}" is open. Forms: ${names.join(', ')}.`
            : `Name the form: ${names.join(', ')}.`
        );
      }
      if (args.undo === true) return domForm.undo();
      if (args.fix && typeof args.fix === 'object') return domForm.fixLetters(args.fix);
      const values = {
        ...((args.values && typeof args.values === 'object' ? args.values : {}) as Record<string, unknown>),
      };
      // A list for a group of checkboxes (topics, topics_2, …, each labelled with its option): tick the ones named.
      {
        const fields = domForm.fields;
        for (const [key, value] of Object.entries(values)) {
          if (!Array.isArray(value)) continue;
          const group = fields.filter(
            (f) =>
              f.type === 'checkbox' &&
              (f.name === key || (f.name.startsWith(`${key}_`) && /^\d+$/.test(f.name.slice(key.length + 1))))
          );
          if (group.length < 2) continue;
          const wanted = value.map((v) => String(v).trim().toLowerCase());
          delete values[key];
          for (const f of group) values[f.name] = wanted.includes(f.label.trim().toLowerCase());
        }
      }
      const replace = Array.isArray(args.replace_user_values) ? args.replace_user_values.map(String) : [];
      return domForm.fillValues(values, replace);
    }
    if (args.undo === true) return form.undo();
    if (args.fix && typeof args.fix === 'object') return form.fixLetters(args.fix);
    const values = (args.values && typeof args.values === 'object' ? args.values : {}) as Record<string, unknown>;
    return form.fill({ values, replace_user_values: args.replace_user_values });
  }

  /** `omnio_act`: an action of the app, or a button of the screen. */
  private async actFor(args: Record<string, unknown>): Promise<unknown> {
    const target = typeof args.target === 'string' ? args.target : '';
    const params = { ...((args.args && typeof args.args === 'object' ? args.args : {}) as Record<string, unknown>) };
    if (args.confirmed === true) params.confirmed = true;
    if (this.actionsRig?.has(target)) return this.actionsRig.call(target, params);
    const regions = this.regionRig?.registry;
    if (regions?.hasActions) {
      const forms = [...this.connectedForms.values()];
      const before = new Map(forms.map((f) => [f, f.fields.map((x) => x.name).join(',')]));
      const result = await this.actionsOf().asOmnio(() =>
        regions.act('activate', { target, confirmed: args.confirmed })
      );
      if (forms.length === 0) return result;
      // What the press did to the forms: a step that opened, or messages of a check that failed.
      await new Promise((resolve) => setTimeout(resolve, 250));
      const after: Record<string, unknown> = {};
      for (const form of forms) {
        if (!form.isConnected) continue;
        form.refresh();
        const fields = form.fields;
        const problems: Record<string, unknown> = Object.fromEntries(
          fields.filter((f) => f.error).map((f) => [f.name, f.error])
        );
        // Messages that belong to no field Omnio sees, such as of a password field.
        const seen = new Set(fields.map((f) => f.name));
        const hidden = Array.from(form.root.querySelectorAll<HTMLElement>('[aria-invalid="true"]'))
          .filter((el) => !seen.has(el.getAttribute('name') ?? el.id))
          .map((el) => {
            const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
            const text = ids.map((id) => el.ownerDocument.getElementById(id)?.textContent?.trim() ?? '').join(' ');
            return `${el.getAttribute('name') ?? el.id ?? 'a field'}: ${text || 'invalid'}`;
          });
        if (form.errors.length > 0 || hidden.length > 0) problems[form.name] = [...form.errors, ...hidden];
        if (Object.keys(problems).length > 0) after.problems = { ...(after.problems as object), ...problems };
        const names = fields.map((x) => x.name).join(',');
        if (names !== before.get(form)) after[`${form.name}_shows_now`] = fields.map((x) => x.name);
      }
      return { ...(result as object), ...after };
    }
    const names = this.actionsRig?.names() ?? [];
    throw new InteractionToolError(
      `No action "${target}".${names.length > 0 ? ` Actions: ${names.join(', ')}.` : ''} omnio_look shows what is on screen.`
    );
  }

  private lookupToolHandler(name: string): ConversationToolHandler | undefined {
    const handlers = this.userToolHandlers;
    const own =
      typeof handlers === 'function'
        ? handlers(name)
        : Object.prototype.hasOwnProperty.call(handlers, name)
          ? handlers[name]
          : undefined;
    if (own) return own;
    return this.fixedToolHandler(name);
  }

  /**
   * Starts a conversation on its first connection.
   *
   * The conversation must be in the `idle` or `ended` state. The application
   * should call this method synchronously from the handler of a click or a key
   * press: the method creates the AudioContext before its first `await`, as
   * Safari requires.
   *
   * The conversation performs these steps in order:
   *
   * 1. The conversation creates the AudioContext and the player, moves to the
   *    `connecting` state, and clears the transcript and the message log of an
   *    earlier conversation. The app state carries over.
   * 2. Unless the microphone setting is `false`, the conversation opens the
   *    microphone. If the conversation cannot open the microphone, the
   *    `microphone_fallback` option selects whether the start fails.
   * 3. The conversation calls `get_grant`, and connects with the grant.
   * 4. When the server sends
   *    {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready},
   *    the conversation moves to the `live` state, sends the app state, and
   *    starts the player and the microphone source at the sample rates of the
   *    interaction.
   * 5. The conversation starts the AudioContext, and waits at most 1.5 seconds
   *    for it. If the browser holds the AudioContext back, the conversation
   *    starts it at the next pointer or key press of the user. The
   *    `audio_running` field of the snapshot holds `false` until then.
   *
   * When the promise resolves, the conversation has reached the `live` state,
   * and has started the player and the microphone source.
   *
   * When the promise rejects, the conversation is in the `ended` state, and
   * has released the audio. If the start failed, the end has the cause
   * `error`, the `error` field of the snapshot holds the error, and the
   * conversation has emitted the `error` and `ended` events. If the
   * application stopped or disposed of the conversation before it connected,
   * the end has the cause `closed`. In both cases, the application can call
   * `start()` again.
   *
   * @param options - The options that override the options of the constructor.
   * @throws `StateError` If the conversation is in a state other than
   * `idle` or `ended`. The conversation does not change its state.
   * @throws `StateError` If the application stops or disposes of the
   * conversation before the connection is ready.
   * @throws {@link AudioUnavailableError} If the browser does not support Web
   * Audio or AudioWorklet, if the interaction takes input audio other than
   * mono `pcm_s16le` or produces an encoded output format, if the interaction
   * takes another sample rate than `record_before_ready.input_sample_rate`,
   * or if the conversation cannot open the
   * microphone for another reason and `microphone_fallback` is `'fail'`.
   * @throws {@link AudioPermissionError} If the user or the browser denies
   * access to the microphone, and `microphone_fallback` is `'fail'`.
   * @throws {@link AudioDeviceError} If no microphone is found, or the
   * microphone is in use or not readable, and `microphone_fallback` is `'fail'`.
   * @throws {TypeError} If the grant does not hold `ws_url` and
   * `temp_api_key` as strings, or `ws_url` is not a valid URL.
   * @throws The error of the function of the `microphone` option, if it throws
   * and `microphone_fallback` is `'fail'`.
   * @throws The error of `get_grant`, if `get_grant` throws.
   * @throws The error of the session, if the connection fails before the
   * server sends `interaction_ready`.
   */
  start(options: BrowserConversationStartOptions = {}): Promise<void> {
    if (!this.canBegin()) {
      return Promise.reject(new StateError(`Cannot start: the conversation is ${this.status}`));
    }
    this.autoResume = null;
    const microphone = options.microphone ?? this.options.microphone ?? true;
    if (options.speaker_muted !== undefined) this.local.speaker_muted = options.speaker_muted;
    this.releaseAudio();
    // Connect the forms first, so that the grant request carries their app state.
    this.watchForms();
    this.watchRegions();
    let rig: AudioRig;
    try {
      // Before any await: Safari starts an AudioContext only inside the user gesture.
      rig = this.createRig();
    } catch (error) {
      // Ends the conversation as any failed start does.
      const failure = toError(error);
      return this.controller.start(() => Promise.reject(failure)).then(() => undefined);
    }
    this.abortConnect();
    const run = ++this.run;
    this.wantMicrophone = microphone;
    this.setLocal({ microphone_status: 'off', microphone_error: null, grant: null });
    const ready = this.controller.start(() => this.connectTarget(run, rig, microphone, null, this.options.get_grant));
    return this.afterConnect(run, rig, ready);
  }

  /**
   * Continues the conversation on a new interaction that resumes the
   * interaction of the latest connection, or the interaction of
   * `options.interaction_id`.
   *
   * The conversation must be in the `live` or `ended` state, or in the `idle`
   * state with `options.interaction_id`. To continue an ended conversation, or
   * to resume from the `idle` state, the application should call this method
   * synchronously from the handler of a click or a key press, as for
   * `start()`: the method then creates a new AudioContext before its first
   * `await`.
   *
   * The conversation performs these steps in order:
   *
   * 1. If the conversation is in the `idle` or `ended` state, the conversation
   *    creates a new AudioContext and player.
   * 2. The conversation moves to the `resuming` state.
   * 3. If a connection is open, the conversation ends its interaction. The
   *    conversation aborts the running tool calls, stops Omnio's speech, waits
   *    at most `stop_grace_ms` for the final playback positions, sends
   *    {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop | stop},
   *    waits at most 5 seconds for
   *    {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended},
   *    and closes the connection. The microphone and the AudioContext keep
   *    running.
   * 4. If the conversation was in the `ended` state, the conversation opens
   *    the microphone again, if the earlier conversation had it open, as
   *    `start()` does. In the `idle` state, the conversation opens the
   *    microphone as `start()` does.
   * 5. The conversation calls `get_grant` with the id of the interaction to
   *    resume, and connects with the grant.
   * 6. When the server sends
   *    {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready},
   *    the conversation moves to the `live` state, and sends the user's audio,
   *    text and events that it has held.
   *
   * In the `resuming` state, the conversation holds the user's audio, text and
   * events, up to the limits of the `hold` option. The transcript and the app
   * state carry over. A resume from the `idle` state begins with an empty
   * transcript. If the conversation was in the `live` state, the new
   * interaction must use the same input and output sample rates as the
   * interaction it replaces.
   *
   * When the promise resolves, the new connection is ready. If the
   * conversation was in the `ended` state, the conversation has also started
   * the audio, as `start()` does.
   *
   * When the promise rejects, the conversation is in the `ended` state, and
   * has released the audio, as after a failed `start()`.
   *
   * @param options - The interaction to resume, and the microphone setting.
   * @throws `StateError` If the conversation is in a state other than
   * `live` or `ended`, or in the `idle` state without
   * `options.interaction_id`. The conversation does not change its state.
   * @throws {TypeError} If `options.interaction_id` is set and is not a
   * non-empty string. The conversation does not change its state.
   * @throws `StateError` If the conversation was in the `live` state,
   * and the new interaction uses other sample rates. The conversation ends
   * with the cause `error`.
   * @throws `StateError` If the application stops or disposes of the
   * conversation before the new connection is ready.
   * @throws The errors of {@link BrowserConversation.start} for the
   * AudioContext, the microphone, the grant and the connection.
   * @see {@link https://docs.soniox.com/omnio/resume | Resume}
   */
  resume(options: BrowserConversationResumeOptions = {}): Promise<void> {
    this.autoResume = null;
    return this.resumeWith(options, null);
  }

  /**
   * Resumes as `resume()` does. With `autoDelayMs`, the resume is an attempt of the automatic resume, which first waits
   * that long, and until the browser is online, in the `resuming` state.
   */
  private resumeWith(options: BrowserConversationResumeOptions, autoDelayMs: number | null): Promise<void> {
    const status = this.status;
    const chosen = options.interaction_id;
    if (chosen !== undefined && (typeof chosen !== 'string' || chosen === '')) {
      return Promise.reject(new TypeError('`interaction_id` must be a non-empty string'));
    }
    if (status === 'idle' ? chosen === undefined : status !== 'live' && status !== 'ended') {
      const why = status === 'idle' ? 'idle, and no interaction_id was given' : status;
      return Promise.reject(new StateError(`Cannot resume: the conversation is ${why}`));
    }
    const previous = chosen ?? this.controller.interactionId;
    this.watchForms();
    this.watchRegions();
    let rig = this.rig;
    let microphone: BrowserConversationMicrophone = false;
    if (!rig) {
      try {
        rig = this.createRig();
      } catch (error) {
        const failure = toError(error);
        return this.controller.resume(() => Promise.reject(failure)).then(() => undefined);
      }
      microphone = options.microphone ?? (status === 'idle' ? (this.options.microphone ?? true) : this.wantMicrophone);
      this.wantMicrophone = microphone;
      this.setLocal({ microphone_status: 'off', microphone_error: null });
    }
    this.abortConnect();
    const run = ++this.run;
    const target = rig;
    const ready = this.controller.resume(() =>
      this.connectTarget(run, target, microphone, previous, this.options.get_grant, autoDelayMs)
    );
    return this.afterConnect(run, target, ready);
  }

  /**
   * Opens the microphone in a conversation that has none, without restarting
   * the audio.
   *
   * The method resolves with `false` unless the conversation is in the
   * `connecting`, `live` or `resuming` state. If the microphone is already
   * open, the method resolves with `true` and does nothing else. A
   * microphone whose track the browser has ended, as the browser does when
   * the user revokes the permission, does not count as open: the method opens
   * it again.
   *
   * The conversation asks the browser for the microphone with the `microphone`
   * option of the constructor, or with the default constraints if that option
   * is `false` or not set. If the microphone source has started, the
   * conversation connects the stream to the source in place of silence, and
   * emits `microphone_stream`. Otherwise, the microphone source takes the
   * stream when it starts.
   *
   * When the promise resolves with `true`, `microphone_status` holds `'on'`,
   * and a later resume of the ended conversation opens the microphone again.
   * When the promise resolves with `false`, the microphone is not open. If the
   * conversation could not open the microphone, `microphone_status` holds
   * `'blocked'` and `microphone_error` holds the error. The promise does not
   * reject.
   *
   * @returns Whether the microphone is open.
   */
  async openMicrophone(): Promise<boolean> {
    const rig = this.rig;
    if (!rig || this.isStopping()) return false;
    if (this.local.microphone_status === 'on' && !this.microphoneEnded(rig)) return true;
    const option =
      this.options.microphone === undefined || this.options.microphone === false ? true : this.options.microphone;
    let stream: MediaStream;
    try {
      stream = await this.requestMicrophone(option);
    } catch (error) {
      if (this.rig === rig) this.setLocal({ microphone_status: 'blocked', microphone_error: toError(error) });
      return false;
    }
    if (this.rig !== rig || this.isStopping()) {
      stopTracks(stream);
      return false;
    }
    if (rig.mic) {
      try {
        rig.mic.setInput(stream);
      } catch {
        stopTracks(stream);
        return false;
      }
      this.announceMicrophone(stream);
    } else {
      // Before ready, the microphone source picks it up; on WebRTC, the peer connection sends it.
      stopTracks(rig.stream);
      rig.stream = stream;
      const session = this.controller.session;
      if (session?.transport === 'webrtc') {
        void session.setAudioTrack(this.cloneRtcTrack(rig)).catch(() => undefined);
        if (this.controller.ready) this.startMicTap(rig);
      }
    }
    this.wantMicrophone = option;
    this.setLocal({ microphone_status: 'on', microphone_error: null });
    return true;
  }

  /**
   * Waits until no output of Omnio is playing.
   *
   * The promise resolves when no output is playing, when the connection ends,
   * or after `timeout_ms`, whichever comes first. The promise does not reject.
   * See {@link Conversation.waitForPlaybackIdle}.
   *
   * @param timeout_ms - The longest wait, in milliseconds. The default is 30000.
   */
  waitForPlaybackIdle(timeout_ms?: number): Promise<void> {
    return this.controller.waitForPlaybackIdle(timeout_ms);
  }

  /**
   * Mutes or unmutes the microphone.
   *
   * While the microphone is muted, the microphone source zeroes the samples,
   * and the conversation goes on streaming them. The setting stays in effect
   * for later conversations.
   *
   * @param muted - If `true`, the microphone source zeroes the samples.
   */
  setMicrophoneMuted(muted: boolean): void {
    if (this.rig?.mic) this.rig.mic.muted = muted;
    if (this.rig?.rtcTrack) this.rig.rtcTrack.enabled = !muted;
    if (this.rig?.micTap) this.rig.micTap.muted = muted;
    this.setLocal({ microphone_muted: muted });
  }

  /**
   * Mutes or unmutes Omnio's audio.
   *
   * While the speaker is muted, the player plays Omnio's audio silently.
   * Muting does not change the playback timing or the position reports. The
   * setting stays in effect for later conversations.
   *
   * @param muted - If `true`, the player plays Omnio's audio silently.
   */
  setSpeakerMuted(muted: boolean): void {
    if (this.rig) this.rig.player.speakerMuted = muted;
    if (this.rig?.speaker) this.rig.speaker.muted = muted;
    this.setLocal({ speaker_muted: muted });
  }

  /**
   * Sends text that the user typed, in a
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#user_text | user_text}
   * message. See {@link Conversation.sendUserText}.
   *
   * @returns A promise that resolves with whether the conversation sent the
   * text. The promise does not reject.
   */
  sendUserText(text: string): Promise<boolean> {
    return this.controller.sendUserText(text);
  }

  /**
   * Sends an
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#event | event}
   * message. See {@link Conversation.sendEvent}.
   *
   * @returns A promise that resolves with whether the conversation sent the
   * event. The promise does not reject.
   */
  sendEvent(
    source: InteractionEventSource,
    content: string | object,
    options?: { allow_interrupting_user?: boolean | undefined }
  ): Promise<boolean> {
    return this.controller.sendEvent(source, content, options);
  }

  /** Sets the state of one part of the application. See {@link ConversationAppStateManager.set}. */
  setAppState(name: string, content: ConversationAppStateContent): void {
    this.controller.setAppState(name, content);
  }

  /**
   * Stops Omnio's speech.
   *
   * The method does nothing unless the conversation is in the `live` state.
   * The player drops the audio that it has not played yet. The conversation
   * reports the final playback position of each output, and sends
   * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop_agent_output | stop_agent_output}.
   * The conversation stays in the `live` state.
   *
   * @see {@link https://docs.soniox.com/omnio/playback-and-interruptions | Playback and interruptions}
   */
  stopAgentOutput(): void {
    this.controller.stopAgentOutput();
  }

  /**
   * Ends the conversation.
   *
   * The conversation releases the microphone at once, in every state. The
   * rest depends on the state of the conversation:
   *
   * - In the `live` state, the conversation moves to the `stopping` state,
   *   aborts the running tool calls, and stops Omnio's speech. The conversation
   *   waits at most `stop_grace_ms` for the final playback positions, sends
   *   {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop | stop},
   *   and waits for
   *   {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended},
   *   at most `options.timeout_ms` if the application passes it. When that
   *   time runs out, the conversation closes the connection, and ends with
   *   the cause `closed`.
   * - In the `connecting` or `resuming` state, the conversation closes the
   *   connection without sending `stop`, and moves to the `ended` state with
   *   the cause `closed`.
   * - In the `idle` or `ended` state, the method ends nothing.
   *
   * The application can call the method more than once. While the
   * conversation is in the `stopping` state, every call returns the promise of
   * the first call.
   *
   * When the promise resolves, the conversation is in the `ended` state, or
   * still in the `idle` state, and has released the audio. The promise does
   * not reject.
   *
   * @param options - The longest wait for the server to end the interaction.
   * @returns The end of the conversation. After the server sends
   * `interaction_ended`, the end has the cause `server` and the reason that
   * the server sent, normally `client_stop`. If the connection drops first,
   * the end has the cause `connection_lost`. In the `connecting`, `resuming`
   * and `idle` states, the end has the cause `closed`. In the `ended` state,
   * the method returns the existing end.
   */
  stop(options?: ConversationStopOptions): Promise<ConversationEndInfo> {
    this.autoResume = null;
    this.releaseMicrophone();
    return this.controller.stop(options);
  }

  /**
   * Ends the conversation after Omnio's queued speech has played.
   *
   * In the `live` state, the conversation waits until no output is playing,
   * for at most `timeout_ms`, and then waits until it has sent the queued
   * text, events and tool results. The microphone stays open during the wait.
   * The conversation then ends as {@link BrowserConversation.stop} does. In
   * the other states, the conversation ends as `stop()` does without waiting.
   *
   * @param timeout_ms - The longest wait for the playback, in milliseconds.
   * The default is 30000.
   * @returns The end of the conversation, as for `stop()`. The promise does
   * not reject.
   */
  stopAfterPlayback(timeout_ms?: number): Promise<ConversationEndInfo> {
    return this.controller.stopAfterPlayback(timeout_ms);
  }

  /**
   * Closes the connection without sending `stop`, and releases the audio.
   *
   * In the `connecting`, `live`, `resuming` or `stopping` state, the
   * conversation closes the connection without sending `stop`, and moves to
   * the `ended` state with the cause `closed`. A pending call of `start()` or
   * `resume()` that has not connected yet then rejects with a
   * `StateError`. In every state, the conversation then releases the
   * microphone, the player, the gesture listeners and the AudioContext. The
   * conversation does not close an AudioContext that the application passed
   * in `audio_context`.
   *
   * The conversation releases the audio by itself when it ends, but it does
   * not close the connection by itself, except when the page goes away (see
   * the `stop_on_page_hide` option). The application should call this method
   * when it no longer needs the conversation. The application can call
   * `start()` again afterwards.
   */
  dispose(): void {
    this.unwatchForms();
    this.regionRig?.dom?.unwatch();
    this.autoResume = null;
    this.abortConnect();
    this.run++;
    this.controller.close();
    this.releaseAudio();
  }

  // ---------------------------------------------------------------------------
  // Connections

  private get status(): ConversationStatus {
    return this.controller.getSnapshot().status;
  }

  private isStopping(): boolean {
    return this.status === 'stopping';
  }

  private canBegin(): boolean {
    const status = this.status;
    return status === 'idle' || status === 'ended';
  }

  private isCurrent(run: number, rig: AudioRig): boolean {
    return run === this.run && this.rig === rig;
  }

  /**
   * Ends the conversation when the page goes away, with the `stop_on_page_hide` option. The browser runs
   * no later task after `pagehide`, so the handler works synchronously: it sends `stop` if the connection
   * is ready, so that the server records `client_stop`, and closes the connection as `dispose()` does.
   */
  private readonly onPageHide = (): void => {
    const session = this.controller.session;
    if (session?.state === 'ready') session.stop().catch(() => undefined);
    this.dispose();
  };

  /** Aborts the signal of the pending connect, if there is one. */
  private abortConnect(): void {
    this.connectAbort?.abort();
    this.connectAbort = null;
  }

  /**
   * Opens the microphone if the setting asks for one, gets a grant, and
   * creates the session of the connection. Throws a `StateError` if a
   * later run has replaced `run`, or the rig has changed, while the method
   * waited.
   */
  private async connectTarget(
    run: number,
    rig: AudioRig,
    microphone: BrowserConversationMicrophone,
    resumedFrom: string | null,
    getGrant: BrowserConversationGetGrant<G>,
    autoDelayMs: number | null = null
  ): Promise<ConversationConnectTarget> {
    const abort = new AbortController();
    this.connectAbort = abort;
    const { signal } = abort;
    if (autoDelayMs !== null) {
      if (autoDelayMs > 0) await untilAborted(new Promise((resolve) => setTimeout(resolve, autoDelayMs)), signal);
      const online = await waitUntilOnline(signal, ONLINE_SETTLE_MS, RESUME_OFFLINE_MS);
      if (!online && this.isCurrent(run, rig)) {
        if (this.autoResume) this.autoResume.left = 0;
        throw new ConnectionError('The browser stayed offline');
      }
      if (!this.isCurrent(run, rig)) throw new StateError('The interaction was stopped before it connected');
    }
    if (microphone !== false) {
      // Asked before the grant, so the permission prompt comes with the user's click.
      let stream: MediaStream | null = null;
      let failure: Error | null = null;
      try {
        stream = await this.requestMicrophone(microphone);
      } catch (error) {
        failure = toError(error);
      }
      if (!this.isCurrent(run, rig)) {
        stopTracks(stream);
        throw new StateError('The interaction was stopped before it connected');
      }
      if (failure) {
        if (this.options.microphone_fallback !== 'text') throw failure;
        this.wantMicrophone = false;
        this.setLocal({ microphone_status: 'blocked', microphone_error: failure });
      } else {
        stopTracks(rig.stream);
        rig.stream = stream;
        this.setLocal({ microphone_status: 'on', microphone_error: null });
      }
    }

    let recording: Promise<void> | null = null;
    const early = this.options.record_before_ready;
    if (early && !rig.mic && this.local.microphone_status === 'on') {
      this.earlyAudio = [];
      recording = this.startMicrophone(rig, early.input_sample_rate);
      // Awaited after the grant; this keeps an early rejection from counting as unhandled.
      recording.catch(() => undefined);
    }

    const appState = this.controller.appState;
    let grant: G;
    const grantAbort = new AbortController();
    const abortGrant = () => grantAbort.abort();
    signal.addEventListener('abort', abortGrant, { once: true });
    if (signal.aborted) abortGrant();
    try {
      const pending = untilAborted(
        Promise.resolve().then(() =>
          getGrant({
            initial_state: appState.toInitialState({ resume: resumedFrom !== null }),
            resume_interaction_id: resumedFrom,
            ui_tools: this.sendUiTools(),
            signal: grantAbort.signal,
          })
        ),
        signal
      );
      grant = await (autoDelayMs === null ? pending : within(pending, RESUME_GRANT_MS, abortGrant));
    } catch (error) {
      if (!this.isCurrent(run, rig)) throw new StateError('The interaction was stopped before it connected');
      throw error;
    } finally {
      signal.removeEventListener('abort', abortGrant);
    }
    if (recording) await recording;
    if (!this.isCurrent(run, rig)) throw new StateError('The interaction was stopped before it connected');
    if (this.connectAbort === abort) this.connectAbort = null;
    checkGrant(grant);
    this.setLocal({ grant });
    // A running microphone source keeps the WebSocket: the WebRTC track would bypass it.
    const webrtc = this.options.webrtc !== false && !rig.mic && offersWebRtc(grant);
    const target = connectTargetFromGrant(grant, {
      ...this.options.session_options,
      auth_transport: 'protocol-list',
      ...(webrtc && {
        webrtc: {
          audio_track: this.cloneRtcTrack(rig),
          on_audio_track: (track, stream) => this.playRemoteTrack(rig, track, stream),
        },
      }),
    });
    // The conversation goes on over the WebSocket; the cause is worth a warning.
    target.session.on('transport_change', ({ cause }) => this.emit('warning', cause));
    target.session.on('connection_health_change', ({ health }) => {
      if (this.controller.session === target.session && this.local.connection_health !== null) this.setHealth(health);
    });
    return target;
  }

  /**
   * Replaces the WebRTC clone of the microphone track with a new clone of the track of `rig.stream`, enabled
   * unless the microphone is muted. Returns the clone, or `null` without a microphone stream.
   */
  private cloneRtcTrack(rig: AudioRig): MediaStreamTrack | null {
    stopTrack(rig.rtcTrack);
    const track = rig.stream?.getAudioTracks()[0]?.clone() ?? null;
    if (track) track.enabled = !this.local.microphone_muted;
    rig.rtcTrack = track;
    return track;
  }

  private playRemoteTrack(rig: AudioRig, track: MediaStreamTrack, stream: MediaStream | null): void {
    const speaker = rig.speaker;
    if (this.rig !== rig || !speaker) return;
    const remote = stream ?? new MediaStream([track]);
    speaker.srcObject = remote;
    speaker.muted = this.local.speaker_muted;
    Promise.resolve()
      .then(() => speaker.play())
      .catch((error: unknown) => this.emit('warning', toError(error)));
    rig.remoteStream = remote;
    // The track can arrive after interaction_ready.
    if (this.controller.session?.transport === 'webrtc' && this.controller.ready) this.startSpeakerTap(rig);
  }

  /**
   * On the WebRTC transport, at `interaction_ready`, taps the microphone track and the remote track for the
   * `microphone_audio` and `played_audio` events. The microphone source and the player emit them on the WebSocket.
   */
  private startTaps(): void {
    const rig = this.rig;
    if (!rig) return;
    if (this.controller.session?.transport !== 'webrtc') {
      // The microphone source and the player emit the events on the WebSocket.
      this.stopTaps(rig);
      return;
    }
    this.startMicTap(rig);
    this.startSpeakerTap(rig);
  }

  /**
   * Starts the tap of each audio event that gained its first listener, and stops the tap of each that lost
   * its last one. The taps run only on a ready WebRTC connection.
   */
  private updateTaps(): void {
    const rig = this.rig;
    if (!rig) return;
    if (this.listenerCount('microphone_audio') === 0 && rig.micTap) {
      rig.micTap.stop();
      rig.micTap = null;
    }
    if (this.listenerCount('played_audio') === 0 && rig.speakerTap) {
      rig.speakerTap.stop();
      rig.speakerTap = null;
    }
    if (this.controller.session?.transport === 'webrtc' && this.controller.ready && !this.isStopping()) {
      if (!rig.micTap) this.startMicTap(rig);
      if (!rig.speakerTap) this.startSpeakerTap(rig);
    }
  }

  /** Copies the audio track of a stream, for a tap that stops the tracks it plays. */
  private static tapStream(stream: MediaStream | null): MediaStream | null {
    const track = stream?.getAudioTracks()[0];
    if (!track || typeof MediaStream !== 'function') return null;
    return new MediaStream([track.clone()]);
  }

  private startMicTap(rig: AudioRig): void {
    if (this.listenerCount('microphone_audio') === 0) return;
    const rate = this.controller.ready?.input_sample_rate;
    const input = BrowserConversation.tapStream(rig.stream);
    if (rig.micTap) {
      // A new microphone stream, or a new connection: the running tap takes the new input.
      try {
        rig.micTap.setInput(input);
      } catch {
        stopTracks(input);
      }
      return;
    }
    if (!rate || !input) {
      stopTracks(input);
      return;
    }
    const tap = new PcmMicrophoneSource(rig.context, rate, this.options.pcm_microphone);
    tap.muted = this.local.microphone_muted;
    rig.micTap = tap;
    let pending: { pcm: Int16Array; at: number; muted: boolean } | null = null;
    tap
      .start(
        {
          onPcm: (pcm, at, muted) => {
            pending = { pcm, at, muted };
          },
          onData: () => {
            const chunk = pending;
            pending = null;
            if (!chunk || this.rig !== rig) return;
            this.emit('microphone_audio', chunk.pcm, {
              at: chunk.at,
              wall_at: toWallClock(chunk.at),
              sample_rate: rate,
              muted: chunk.muted,
              sent: this.status === 'live' || this.status === 'stopping',
            });
          },
          onError: (error) => this.emit('warning', error),
        },
        input
      )
      .catch((error: unknown) => {
        if (rig.micTap === tap) rig.micTap = null;
        this.emit('warning', toError(error));
      });
  }

  private startSpeakerTap(rig: AudioRig): void {
    if (this.listenerCount('played_audio') === 0) return;
    const rate = this.controller.ready?.output_sample_rate;
    const input = BrowserConversation.tapStream(rig.remoteStream);
    if (rig.speakerTap) {
      // The remote track of a new connection.
      if (!input) return;
      try {
        rig.speakerTap.setInput(input);
      } catch {
        stopTracks(input);
      }
      return;
    }
    if (!rate || !input) {
      stopTracks(input);
      return;
    }
    const tap = new PcmMicrophoneSource(rig.context, rate, this.options.pcm_microphone);
    rig.speakerTap = tap;
    tap
      .start(
        {
          onPcm: (pcm, at) => {
            if (this.rig !== rig) return;
            const samples = new Float32Array(pcm.length);
            for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i]! / 0x8000;
            this.emit('played_audio', samples, {
              at,
              wall_at: toWallClock(at),
              sample_rate: rate,
              // The estimate of the player: the <audio> element plays through the same output.
              latency_s: rig.player.latency_s,
            });
          },
          onData: () => {},
          onError: (error) => this.emit('warning', error),
        },
        input
      )
      .catch((error: unknown) => {
        if (rig.speakerTap === tap) rig.speakerTap = null;
        this.emit('warning', toError(error));
      });
  }

  private stopTaps(rig: AudioRig): void {
    rig.micTap?.stop();
    rig.micTap = null;
    rig.speakerTap?.stop();
    rig.speakerTap = null;
    rig.remoteStream = null;
  }

  /**
   * Waits until the connection is ready, and then starts the AudioContext, or
   * leaves gesture listeners that start it at the next user gesture. Does
   * nothing after the connection is ready if a later run has replaced `run`,
   * or the rig has already started its AudioContext.
   */
  private async afterConnect(run: number, rig: AudioRig, ready: Promise<InteractionReadyMessage>): Promise<void> {
    await ready;
    if (!this.isCurrent(run, rig) || rig.resume) return;
    const resumed = await resumeAudioContext(rig.context, { timeout_ms: RESUME_TIMEOUT_MS });
    if (this.rig !== rig || rig.resume) {
      resumed.dispose();
      return;
    }
    rig.resume = resumed;
    this.setLocal({ audio_running: rig.context.state === 'running' });
  }

  /**
   * Resolves the microphone setting to constraints, checks the permission, and
   * asks the browser for a stream with the constraints over the defaults.
   */
  private async requestMicrophone(option: Exclude<BrowserConversationMicrophone, false>): Promise<MediaStream> {
    const constraints = typeof option === 'function' ? await option() : option === true ? {} : option;
    const permissions = this.options.permissions;
    if (permissions) {
      const result = await permissions.check('microphone');
      if (result.status === 'denied' && !result.can_request) throw new AudioPermissionError();
      if (result.status === 'unavailable') throw new AudioUnavailableError('No microphone is available');
    }
    const merged: MediaTrackConstraints = { ...DEFAULT_PCM_MICROPHONE_CONSTRAINTS, ...constraints };
    const stream = await acquireMicrophoneStream(merged);
    this.askedConstraints.set(stream, merged);
    return stream;
  }

  // ---------------------------------------------------------------------------
  // Audio

  private createRig(): AudioRig {
    const given = this.options.audio_context;
    const context = given ?? createInteractionAudioContext();
    // Also inside the gesture: Safari may hold back a context nobody resumed.
    const resumed = context.resume().catch(() => {});
    const player = new AgentAudioPlayer(context, this.options.player);
    player.speakerMuted = this.local.speaker_muted;
    player.onPlayed = (samples, at, sample_rate) => {
      this.emit('played_audio', samples, { at, wall_at: toWallClock(at), sample_rate, latency_s: player.latency_s });
    };
    // Modules load once the context runs, or after a second if the browser holds it back: WebKitGTK freezes the
    // page when the context starts while a module loads.
    let release!: () => void;
    const started = new Promise<void>((resolve) => (release = resolve));
    const timer = setTimeout(release, 1000);
    void resumed.then(release);
    void started.then(() => clearTimeout(timer));
    holdWorkletLoads(context, started);
    // Both modules load while the grant is fetched; the nodes wait for interaction_ready.
    void started.then(() => {
      if (this.rig !== rig) return;
      preloadAgentPlayerWorklet(context, this.options.player?.worklet_url).catch(() => {});
      preloadPcmMicrophoneWorklet(context, this.options.pcm_microphone?.worklet_url).catch(() => {});
    });

    // Created in the gesture, like the context, so that the browser lets it play.
    const speaker = typeof document !== 'undefined' ? document.createElement('audio') : null;
    if (speaker) {
      speaker.autoplay = true;
      speaker.muted = this.local.speaker_muted;
    }
    const rig: AudioRig = {
      context,
      ownsContext: !given,
      player,
      mic: null,
      stream: null,
      rtcTrack: null,
      speaker,
      remoteStream: null,
      micTap: null,
      speakerTap: null,
      onOffline: () => {
        if (this.rig === rig) this.controller.session?.interruptWebRtc();
      },
      onOnline: () => {
        if (rig.onlineTimer) clearTimeout(rig.onlineTimer);
        rig.onlineTimer = setTimeout(() => {
          rig.onlineTimer = null;
          if (this.rig === rig) this.controller.session?.restartIce();
        }, ONLINE_SETTLE_MS);
      },
      onlineTimer: null,
      outputRate: null,
      permission: null,
      onPermissionChange: () => {
        if (this.rig === rig && rig.permission?.state === 'granted') void this.reopenMicrophone(rig);
      },
      resume: null,
      onStateChange: () => {
        if (this.rig === rig) this.setLocal({ audio_running: context.state === 'running' });
      },
      releaseWorklets: release,
    };
    if (typeof context.addEventListener === 'function') context.addEventListener('statechange', rig.onStateChange);
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('offline', rig.onOffline);
      window.addEventListener('online', rig.onOnline);
      if (this.options.stop_on_page_hide !== false) window.addEventListener('pagehide', this.onPageHide);
    }
    this.watchMicrophonePermission(rig);
    this.rig = rig;
    this.local.audio_running = context.state === 'running';
    this.publish();
    return rig;
  }

  /** Creates the playback sink that the controller drives. The sink forwards every call to the player of the current rig. */
  private createSink(): AgentAudioSink {
    return {
      attach: (reporter, format) => this.attachAudio(reporter, format),
      start: (index) => this.rig?.player.start(index),
      write: (index, audio) => this.rig?.player.write(index, audio),
      end: (index) => this.rig?.player.end(index),
      cancel: (index) => this.rig?.player.cancel(index),
      // Output indexes start anew on each connection, and the player's worklet
      // remembers finished ones: each connection gets a fresh player node.
      detach: () => this.rig?.player.detach(),
    };
  }

  /**
   * Attaches the player, and starts the microphone source at the input sample
   * rate, when the server sends `interaction_ready`. If the microphone source
   * is already running, after a resume of a live conversation, the method
   * attaches only the player. Throws an {@link AudioUnavailableError} if the
   * interaction takes input audio other than mono `pcm_s16le`, or if a
   * microphone source that started before ready records at another sample
   * rate. Throws a `StateError` if a running microphone source of a resumed
   * conversation has other sample rates than the interaction.
   */
  private async attachAudio(reporter: AgentAudioReporter, format: AgentAudioFormat): Promise<void> {
    const rig = this.rig;
    if (!rig) throw new StateError('The audio of the interaction was released');
    const ready = this.controller.ready;
    if (!ready) throw new StateError('The interaction is not ready');
    const unsupported = unsupportedInput(ready);
    if (unsupported !== null) throw new AudioUnavailableError(unsupported);
    const inputRate = ready.input_sample_rate as number;
    if (rig.mic && rig.outputRate === null && rig.mic.sample_rate !== inputRate) {
      throw new AudioUnavailableError(
        `The interaction takes audio at ${inputRate} Hz, but record_before_ready.input_sample_rate is ${rig.mic.sample_rate} Hz`
      );
    }
    if (
      rig.mic &&
      rig.outputRate !== null &&
      (rig.mic.sample_rate !== inputRate || rig.outputRate !== format.sample_rate)
    ) {
      throw new StateError(
        `The new interaction uses other sample rates (in ${inputRate} Hz, out ${format.sample_rate} Hz) ` +
          `than the conversation (in ${rig.mic.sample_rate} Hz, out ${rig.outputRate} Hz)`
      );
    }
    rig.outputRate = format.sample_rate;
    if (rig.mic) {
      await rig.player.attach(reporter, format);
      return;
    }
    await Promise.all([rig.player.attach(reporter, format), this.startMicrophone(rig, inputRate)]);
  }

  private async startMicrophone(rig: AudioRig, sampleRate: number): Promise<void> {
    const mic = new PcmMicrophoneSource(rig.context, sampleRate, this.options.pcm_microphone);
    mic.muted = this.local.microphone_muted;
    rig.mic = mic;
    const stream = rig.stream;
    rig.stream = null;
    let tap: { pcm: Int16Array; at: number; muted: boolean } | null = null;
    try {
      await mic.start(
        {
          onPcm: (pcm, at, muted) => {
            tap = { pcm, at, muted };
          },
          onData: (chunk) => {
            const sent = this.sendMicrophoneAudio(chunk);
            const t = tap;
            tap = null;
            if (t) {
              this.emit('microphone_audio', t.pcm, {
                at: t.at,
                wall_at: toWallClock(t.at),
                sample_rate: sampleRate,
                muted: t.muted,
                sent,
              });
            }
          },
          onError: (error) => this.emit('warning', error),
        },
        stream
      );
    } catch (error) {
      stopTracks(stream);
      throw error;
    }
    if (stream && this.rig === rig) this.announceMicrophone(stream);
  }

  /** Sends a chunk of microphone audio, or holds the chunk while the conversation records before ready. */
  private sendMicrophoneAudio(chunk: ArrayBuffer): boolean {
    const held = this.earlyAudio;
    if (!held) return this.controller.sendAudio(chunk);
    const now = performance.now();
    held.push({ at: now, chunk });
    const oldest = now - (this.options.hold?.audio_ms ?? DEFAULT_HOLD_AUDIO_MS);
    const keep = held.findIndex((item) => item.at >= oldest);
    held.splice(0, keep < 0 ? held.length : keep);
    return true;
  }

  /**
   * Sends the audio that the conversation recorded before `interaction_ready`, when the server sends
   * `interaction_ready`. The controller emits `ready` after it has moved to the `live` state, and before
   * the microphone source delivers its next chunk. The conversation drops the audio if the interaction
   * takes another format, channel count or sample rate; `attachAudio()` then ends the conversation.
   */
  private sendEarlyAudio(ready: InteractionReadyMessage): void {
    const held = this.earlyAudio;
    this.earlyAudio = null;
    if (!held || unsupportedInput(ready) !== null || this.rig?.mic?.sample_rate !== ready.input_sample_rate) return;
    for (const item of held) {
      if (!this.controller.sendAudio(item.chunk)) break;
    }
  }

  private announceMicrophone(stream: MediaStream): void {
    const settings = stream.getAudioTracks()[0]?.getSettings() ?? {};
    this.emit('microphone_stream', { stream, settings, constraints: this.askedConstraints.get(stream) ?? {} });
  }

  /**
   * Starts watching the microphone permission of the browser for a rig. The conversation does nothing if the
   * browser cannot report the permission, as some browsers cannot.
   */
  private watchMicrophonePermission(rig: AudioRig): void {
    const permissions = typeof navigator !== 'undefined' ? navigator.permissions : undefined;
    if (typeof permissions?.query !== 'function') return;
    permissions.query({ name: 'microphone' }).then(
      (status) => {
        if (this.rig !== rig || typeof status.addEventListener !== 'function') return;
        rig.permission = status;
        status.addEventListener('change', rig.onPermissionChange);
      },
      () => {
        // The browser cannot report the microphone permission.
      }
    );
  }

  /**
   * Opens the microphone again after the user granted the permission again, if the conversation could not
   * open the microphone, or if the browser ended the track of the microphone, as it does when the user
   * revokes the permission. The conversation does not open a microphone that it did not try to open.
   */
  private async reopenMicrophone(rig: AudioRig): Promise<void> {
    if (this.isStopping()) return;
    const status = this.local.microphone_status;
    if (status === 'blocked' || (status === 'on' && this.microphoneEnded(rig))) await this.openMicrophone();
  }

  /** Whether the browser has ended every audio track of the microphone stream of a rig. */
  private microphoneEnded(rig: AudioRig): boolean {
    const tracks = (rig.mic?.stream ?? rig.stream)?.getAudioTracks() ?? [];
    return tracks.length > 0 && tracks.every((track) => track.readyState === 'ended');
  }

  /** Stops the microphone source and the microphone stream, and sets `microphone_status` to `'off'` if it holds `'on'`. */
  private releaseMicrophone(): void {
    this.earlyAudio = null;
    const rig = this.rig;
    if (!rig) return;
    rig.mic?.stop();
    stopTracks(rig.stream);
    rig.stream = null;
    stopTrack(rig.rtcTrack);
    rig.rtcTrack = null;
    rig.micTap?.stop();
    rig.micTap = null;
    if (this.local.microphone_status === 'on') this.setLocal({ microphone_status: 'off' });
  }

  /** Releases the microphone, the player, the gesture listeners and the AudioContext, if the conversation created it. */
  private releaseAudio(): void {
    this.abortConnect();
    const rig = this.rig;
    if (!rig) return;
    this.releaseMicrophone();
    this.rig = null;
    rig.releaseWorklets();
    rig.player.onPlayed = null;
    rig.player.detach();
    this.stopTaps(rig);
    if (rig.speaker?.srcObject) {
      rig.speaker.pause();
      rig.speaker.srcObject = null;
    }
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('offline', rig.onOffline);
      window.removeEventListener('online', rig.onOnline);
      window.removeEventListener('pagehide', this.onPageHide);
    }
    if (rig.onlineTimer) clearTimeout(rig.onlineTimer);
    rig.onlineTimer = null;
    rig.permission?.removeEventListener('change', rig.onPermissionChange);
    rig.permission = null;
    rig.resume?.dispose();
    if (typeof rig.context.removeEventListener === 'function') {
      rig.context.removeEventListener('statechange', rig.onStateChange);
    }
    if (rig.ownsContext && rig.context.state !== 'closed') void rig.context.close().catch(() => {});
    this.setLocal({ audio_running: false });
  }

  /** Watches the WebSocket connection that became ready, to report its health. */
  private startWatch(): void {
    this.unwatch?.();
    this.unwatch = null;
    const session = this.controller.session;
    // On the WebRTC transport, the session reports the health itself.
    if (session?.transport !== 'websocket') return;
    this.unwatch = watchConnection(session);
  }

  private onStatus(status: ConversationStatus, previous: ConversationStatus): void {
    if (status !== 'live' && status !== 'stopping') {
      this.unwatch?.();
      this.unwatch = null;
      this.setHealth(null);
    }
    // The microphone closes as soon as the conversation stops; the player plays the final positions out.
    if (status === 'stopping') this.releaseMicrophone();
    // A connection lost while the conversation stops ends it, as the application asked.
    if (status === 'ended' && (previous === 'stopping' || !this.resumeAfterEnd())) this.releaseAudio();
  }

  /**
   * Schedules the next automatic resume after an end, with the `resume_on_connection_lost` option: after a
   * dropped connection, or after a failed attempt while attempts are left. Returns whether it scheduled
   * one; the audio then keeps running. The resume begins in a microtask, after the controller has emitted
   * `ended` and settled the promises of `stop()`. If the application stopped, started or disposed of the
   * conversation meanwhile, the microtask releases the audio of the ended conversation instead.
   */
  private resumeAfterEnd(): boolean {
    const option = this.options.resume_on_connection_lost;
    const end = this.controller.getSnapshot().end;
    const ongoing = this.autoResume !== null && this.autoResume.run === this.run ? this.autoResume : null;
    this.autoResume = null;
    if (!option || !this.rig || !end) return false;
    const retriable = ongoing
      ? end.cause === 'error' || end.cause === 'connection_lost'
      : end.cause === 'connection_lost';
    const left = ongoing ? ongoing.left : (option.attempts ?? DEFAULT_RESUME_ATTEMPTS);
    if (!retriable || left < 1) return false;

    const firstDelay = option.delay_ms ?? DEFAULT_RESUME_DELAY_MS;
    const failed = (option.attempts ?? DEFAULT_RESUME_ATTEMPTS) - left;
    const delay = Math.min(firstDelay * 2 ** failed, Math.max(firstDelay, MAX_RESUME_DELAY_MS));
    const pending = { run: this.run, left: left - 1 };
    this.autoResume = pending;
    queueMicrotask(() => {
      if (this.autoResume !== pending || this.run !== pending.run || this.status !== 'ended') {
        if (this.run === pending.run && this.status === 'ended') this.releaseAudio();
        return;
      }
      void this.resumeWith({}, delay).catch(() => undefined);
      // resumeWith() moved to a new run: a failure of this attempt is recognized by it.
      pending.run = this.run;
    });
    return true;
  }

  // ---------------------------------------------------------------------------
  // State and events

  private forwardControllerEvents(): void {
    const c = this.controller;
    c.on('status_change', (update) => this.emit('status_change', update));
    c.on('ready', (ready, info) => this.emit('ready', ready, info));
    c.on('message', (entry) => this.emit('message', entry));
    c.on('agent_output_audio', (audio, message) => this.emit('agent_output_audio', audio, message));
    c.on('agent_output_text_end', (update) => this.emit('agent_output_text_end', update));
    c.on('tool_result', (call, result) => this.emit('tool_result', call, result));
    c.on('ended', (end) => this.emit('ended', end));
    c.on('warning', (error) => this.emit('warning', error));
    c.on('error', (error) => this.emit('error', error));
  }

  private setHealth(health: InteractionConnectionHealth | null): void {
    const old = this.local.connection_health;
    if (old === health) return;
    this.setLocal({ connection_health: health });
    this.emit('connection_health_change', { old_health: old, new_health: health });
  }

  private setLocal(update: Partial<LocalState<G>>): void {
    let changed = false;
    for (const key of Object.keys(update) as (keyof LocalState<G>)[]) {
      if (this.local[key] !== update[key]) changed = true;
    }
    if (!changed) return;
    this.local = { ...this.local, ...update };
    this.publish();
  }

  private compose(): BrowserConversationSnapshot<G> {
    return Object.freeze({ ...this.controller.getSnapshot(), ...this.local });
  }

  private publish(): void {
    // The controller publishes from its constructor, before this.snapshot exists.
    if (!this.snapshot) return;
    const next = this.compose();
    const prev = this.snapshot;
    const keys = Object.keys(next) as (keyof BrowserConversationSnapshot<G>)[];
    if (keys.every((key) => Object.is(prev[key], next[key]))) return;
    this.snapshot = next;
    for (const listener of [...this.snapshotListeners]) listener();
  }
}

/** The most items that one `omnio_show` shows; the others come back in `not_shown`. */
const MAX_SHOW_TARGETS = 8;

/** The arguments of `omnio_fill` that are not values of fields. */
const FILL_ARGS = new Set(['target', 'values', 'replace_user_values', 'fix', 'undo']);

/**
 * Checks that an `omnio_fill` call does exactly one of its three things: fill `values`, `fix` letters, or `undo`.
 * Values given at the top level, without `values`, count as `values`. `replace_user_values` goes only with values.
 */
function fillCall(args: Record<string, unknown>): Record<string, unknown> {
  let values =
    args.values && typeof args.values === 'object' && !Array.isArray(args.values)
      ? (args.values as Record<string, unknown>)
      : undefined;
  if (values === undefined) {
    const loose = Object.fromEntries(Object.entries(args).filter(([key]) => !FILL_ARGS.has(key)));
    if (Object.keys(loose).length > 0) values = loose;
  }
  const hasValues = values !== undefined && Object.keys(values).length > 0;
  const hasFix = Boolean(args.fix && typeof args.fix === 'object');
  const hasUndo = args.undo === true || args.undo === 'true';
  if (Number(hasValues) + Number(hasFix) + Number(hasUndo) !== 1) {
    throw new InteractionToolError('Use exactly one of values, fix or undo.');
  }
  const replace = args.replace_user_values;
  if (!hasValues && Array.isArray(replace) && replace.length > 0) {
    throw new InteractionToolError('replace_user_values goes only with values.');
  }
  return {
    ...(typeof args.target === 'string' && { target: args.target }),
    ...(hasValues && { values, ...(replace !== undefined && { replace_user_values: replace }) }),
    ...(hasFix && { fix: args.fix }),
    ...(hasUndo && { undo: true }),
  };
}
