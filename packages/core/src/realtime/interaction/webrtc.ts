import type { InteractionIceServer } from '../../types/interactions-rest.generated.js';
import type { InteractionConnectionHealth, InteractionWebRtcOptions } from '../../types/interactions.js';
import { ConnectionError } from '../errors.js';

/** The label of the data channel that carries the messages of the interaction. */
export const INTERACTIONS_DATA_CHANNEL = 'interactions';

const DEFAULT_CONNECT_TIMEOUT_MS = 10000;
/** The longest wait for ICE gathering. The session then sends the offer with the candidates gathered so far. */
const ICE_GATHERING_TIMEOUT_MS = 5000;
/** The time that the peer connection may stay `disconnected` before the link restarts ICE. */
const DISCONNECTED_GRACE_MS = 2000;
/**
 * The time that the peer connection may stay without a path before the link gives up. The server ends the
 * interaction about 10 seconds after it loses the path, unless a restart offer reaches it; each answered offer
 * gives the new path another 10 seconds.
 */
const RECOVERY_TIMEOUT_MS = 15000;
const RETRY_DELAY_MS = 500;
/**
 * The longest wait between the attempts of one ICE restart. The wait doubles from {@link RETRY_DELAY_MS}.
 */
const MAX_RESTART_DELAY_MS = 2000;
/** The attempts of the first offer, for the status codes that ask the client to send the offer again. */
const OFFER_ATTEMPTS = 3;
/** The attempts of one ICE restart. */
const RESTART_ATTEMPTS = 20;

/**
 * The callbacks of a {@link WebRtcLink}.
 *
 * @internal
 */
export type WebRtcLinkHandlers = {
  /** The data channel has opened, and the link carries messages. */
  open(): void;
  /** A message arrived on the data channel. */
  message(data: unknown): void;
  /** The remote audio track arrived. */
  track(track: MediaStreamTrack, stream: MediaStream | null): void;
  /** The peer connection failed before the data channel opened. The link has closed itself. */
  unavailable(error: ConnectionError): void;
  /** The connection lost its path, or has one again, after the data channel opened. */
  health(health: InteractionConnectionHealth): void;
  /** The connection closed or failed after the data channel opened. The link has closed itself. */
  drop(error: ConnectionError): void;
};

/**
 * The parameters of a {@link WebRtcLink}.
 *
 * @internal
 */
export type WebRtcLinkConfig = {
  /** The absolute `webrtc_url` of the interaction. */
  url: string;
  ice_servers: readonly InteractionIceServer[];
  /** The `temp_api_key` of the interaction. */
  api_key: string;
  options: InteractionWebRtcOptions;
};

/**
 * Returns the function that creates a peer connection: the `peer_connection` option, or the global
 * `RTCPeerConnection`. Returns `null` when neither exists.
 *
 * @internal
 */
export function peerConnectionFactory(
  options: InteractionWebRtcOptions
): ((configuration: RTCConfiguration) => RTCPeerConnection) | null {
  if (options.peer_connection) return options.peer_connection;
  const Global = (globalThis as { RTCPeerConnection?: typeof RTCPeerConnection }).RTCPeerConnection;
  return Global ? (configuration) => new Global(configuration) : null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Waits until ICE gathering for the local description that was just set is complete, or until `timeout_ms` passes.
 * After an ICE restart offer, the state stays `complete` from the previous gathering until the browser starts the
 * new one, so a `complete` counts only after the state has left `complete`.
 */
function waitForIceGathering(pc: RTCPeerConnection, timeout_ms: number): Promise<void> {
  let started = pc.iceGatheringState !== 'complete';
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState !== 'complete') started = true;
      else if (started) done();
    };
    const timer = setTimeout(done, timeout_ms);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

/** Reads the `error_type` and `message` of an error response, for the error message. */
async function describeRefusal(response: Response): Promise<string> {
  let detail = '';
  try {
    const body = (await response.json()) as { error_type?: unknown; message?: unknown };
    if (typeof body?.error_type === 'string') detail += ` ${body.error_type}`;
    if (typeof body?.message === 'string') detail += `: ${body.message}`;
  } catch {
    // Not JSON.
  }
  return `${response.status}${detail}`;
}

/**
 * One WebRTC peer connection to an interaction: the audio tracks, the data channel with the label
 * `interactions`, the SDP offer to the `webrtc_url`, and the ICE restarts to the session URL.
 *
 * The link reports a failure before the data channel opens as `unavailable`, so the session can fall back
 * to the WebSocket. After the data channel opens, the link restarts ICE when the connection state becomes
 * `failed`, when the connection stays `disconnected` for 2 seconds, and when the session calls
 * {@link WebRtcLink.restartIce}. The link reports `drop` when the data channel closes, when the interaction
 * has ended, or when the connection has no path for 15 seconds.
 *
 * The link does not stop the audio track of the application.
 *
 * @see {@link https://docs.soniox.com/omnio/webrtc | WebRTC}
 * @internal
 */
export class WebRtcLink {
  readonly pc: RTCPeerConnection;
  private readonly channel: RTCDataChannel;
  private readonly sender: RTCRtpSender;
  private readonly fetchFn: typeof fetch;
  private sessionUrl: string | null = null;
  private opened = false;
  private closed = false;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private restarting = false;
  private restartAgain = false;
  private interrupted = false;

  constructor(
    private readonly config: WebRtcLinkConfig,
    createPeerConnection: (configuration: RTCConfiguration) => RTCPeerConnection,
    private readonly handlers: WebRtcLinkHandlers
  ) {
    const globalFetch = (globalThis as { fetch?: typeof fetch }).fetch;
    // Bound: a browser refuses a call of `fetch` on another `this`.
    const fetchFn = config.options.fetch ?? globalFetch?.bind(globalThis);
    if (!fetchFn) throw new ConnectionError('WebRTC needs fetch, for the SDP offer');
    this.fetchFn = fetchFn;
    this.pc = createPeerConnection({
      iceServers: config.ice_servers.map((server) => ({
        urls: [...server.urls],
        ...(server.username != null && { username: server.username }),
        ...(server.credential != null && { credential: server.credential }),
      })),
      iceTransportPolicy: 'relay',
      // One transport for the audio and the data channel.
      bundlePolicy: 'max-bundle',
    });
    const track = config.options.audio_track ?? null;
    this.sender = this.pc.addTransceiver(track ?? 'audio', { direction: 'sendrecv' }).sender;
    this.pc.addEventListener('track', (event: RTCTrackEvent) => {
      if (!this.closed && event.track.kind === 'audio') this.handlers.track(event.track, event.streams[0] ?? null);
    });
    this.pc.addEventListener('connectionstatechange', () => this.onConnectionState());

    this.channel = this.pc.createDataChannel(INTERACTIONS_DATA_CHANNEL);
    this.channel.addEventListener('open', () => {
      if (this.closed || this.opened) return;
      this.opened = true;
      this.clearTimer('connectTimer');
      this.handlers.open();
    });
    this.channel.addEventListener('message', (event: MessageEvent) => {
      if (!this.closed) this.handlers.message(event.data);
    });
    this.channel.addEventListener('close', () => {
      if (this.opened) this.drop(new ConnectionError('The WebRTC data channel closed unexpectedly'));
      else this.unavailable(new ConnectionError('The WebRTC data channel closed before it opened'));
    });
  }

  /** Sends the offer, and applies the answer. A failure is reported through `unavailable`. */
  async start(): Promise<void> {
    const timeout = this.config.options.connect_timeout_ms;
    const ms = timeout !== undefined && Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_CONNECT_TIMEOUT_MS;
    this.connectTimer = setTimeout(
      () => this.unavailable(new ConnectionError(`The WebRTC connection did not open within ${ms} ms`)),
      ms
    );
    try {
      await this.pc.setLocalDescription(await this.pc.createOffer());
      await waitForIceGathering(this.pc, ICE_GATHERING_TIMEOUT_MS);
      if (this.closed) return;
      const response = await this.postOffer();
      if (this.closed) return;
      const location = response.headers.get('Location');
      this.sessionUrl = location ? new URL(location, this.config.url).href : null;
      const sdp = await response.text();
      if (this.closed) return;
      await this.pc.setRemoteDescription({ type: 'answer', sdp });
    } catch (error) {
      this.unavailable(
        error instanceof ConnectionError ? error : new ConnectionError('The WebRTC connection failed', error)
      );
    }
  }

  /** Sends a message on the data channel. Throws when the data channel cannot carry it. */
  send(data: string): void {
    if (!this.opened || this.closed || this.channel.readyState !== 'open') {
      throw new ConnectionError('The WebRTC data channel is not open');
    }
    this.channel.send(data);
  }

  /** Replaces the track with the user's audio. `null` sends no audio. */
  setAudioTrack(track: MediaStreamTrack | null): Promise<void> {
    if (this.closed) return Promise.resolve();
    return this.sender.replaceTrack(track);
  }

  /**
   * Restarts ICE, after a network change or on the server's `ice_restart`. A restart that is still running
   * runs once more when it completes. The method does nothing before the data channel opens.
   */
  restartIce(): void {
    if (!this.opened || this.closed) return;
    this.clearTimer('disconnectTimer');
    if (this.restarting) {
      this.restartAgain = true;
      return;
    }
    this.restarting = true;
    void this.runRestart().finally(() => {
      this.restarting = false;
      if (this.restartAgain && !this.closed) {
        this.restartAgain = false;
        this.restartIce();
      } else {
        this.checkHealth();
      }
    });
  }

  /** Reports the connection as interrupted, until it is connected after an ICE restart or a change of its state. */
  interrupt(): void {
    if (!this.opened || this.closed || this.interrupted) return;
    this.interrupted = true;
    this.handlers.health('interrupted');
  }

  /** Closes the data channel and the peer connection, without a callback. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer('connectTimer');
    this.clearTimer('disconnectTimer');
    this.clearTimer('recoveryTimer');
    try {
      this.channel.close();
    } catch {
      // Already closed.
    }
    try {
      this.pc.close();
    } catch {
      // Already closed.
    }
  }

  // ---------------------------------------------------------------------------

  private async postOffer(): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      let response: Response | null = null;
      let failure: unknown = null;
      try {
        response = await this.fetchFn(this.config.url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.config.api_key}`, 'Content-Type': 'application/sdp' },
          body: this.pc.localDescription?.sdp ?? '',
        });
      } catch (error) {
        failure = error;
      }
      if (response?.status === 201) return response;
      const retriable = !response || response.status === 500 || response.status === 503;
      if (!retriable || attempt >= OFFER_ATTEMPTS || this.closed) {
        if (!response) throw new ConnectionError('The WebRTC offer could not reach the server', failure);
        throw new ConnectionError(`The server refused the WebRTC offer: ${await describeRefusal(response)}`);
      }
      await delay(RETRY_DELAY_MS);
    }
  }

  private async runRestart(): Promise<void> {
    if (!this.sessionUrl) return;
    for (let attempt = 1; attempt <= RESTART_ATTEMPTS && !this.closed; attempt++) {
      const outcome = await this.restartOnce(this.sessionUrl);
      if (outcome === 'done' || this.closed) return;
      if (outcome === 'ended') {
        this.drop(new ConnectionError('The interaction ended while the connection was restarting ICE'));
        return;
      }
      if (outcome === 'refused') {
        this.drop(new ConnectionError('The server refused the key of the ICE restart'));
        return;
      }
      // A 409 means another restart is still running on the server.
      await delay(Math.min(RETRY_DELAY_MS * 2 ** (attempt - 1), MAX_RESTART_DELAY_MS));
    }
  }

  private async restartOnce(url: string): Promise<'done' | 'retry' | 'ended' | 'refused'> {
    try {
      await this.pc.setLocalDescription(await this.pc.createOffer({ iceRestart: true }));
      await waitForIceGathering(this.pc, ICE_GATHERING_TIMEOUT_MS);
      if (this.closed) return 'done';
      const response = await this.fetchFn(url, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${this.config.api_key}`, 'Content-Type': 'application/sdp' },
        body: this.pc.localDescription?.sdp ?? '',
      });
      if (this.closed) return 'done';
      if (response.status === 200) {
        const sdp = await response.text();
        if (!this.closed) await this.pc.setRemoteDescription({ type: 'answer', sdp });
        return 'done';
      }
      await this.rollback();
      if (response.status === 404) return 'ended';
      if (response.status === 401) return 'refused';
      return 'retry';
    } catch {
      await this.rollback();
      return 'retry';
    }
  }

  /** Takes back an unanswered offer, so that the next offer starts from a stable state. */
  private async rollback(): Promise<void> {
    if (this.closed || this.pc.signalingState !== 'have-local-offer') return;
    try {
      await this.pc.setLocalDescription({ type: 'rollback' });
    } catch {
      // The next offer fails, and is retried.
    }
  }

  private onConnectionState(): void {
    if (this.closed) return;
    const state = this.pc.connectionState;
    if (!this.opened) {
      if (state === 'failed') this.unavailable(new ConnectionError('The WebRTC connection failed'));
      return;
    }
    switch (state) {
      case 'connected':
        this.clearTimer('disconnectTimer');
        this.clearTimer('recoveryTimer');
        this.checkHealth();
        return;
      case 'disconnected':
        this.lostPath();
        this.disconnectTimer ??= setTimeout(() => {
          this.disconnectTimer = null;
          this.restartIce();
        }, DISCONNECTED_GRACE_MS);
        return;
      case 'failed':
        this.lostPath();
        this.restartIce();
        return;
      case 'closed':
        this.drop(new ConnectionError('The WebRTC connection closed unexpectedly'));
        return;
      default:
    }
  }

  /** Reports an interrupted connection as working again, when it is connected and no ICE restart is running. */
  private checkHealth(): void {
    if (this.closed || !this.interrupted || this.restarting || this.pc.connectionState !== 'connected') return;
    this.interrupted = false;
    this.handlers.health('ok');
  }

  /** Starts the recovery deadline, when the connection loses its path. */
  private lostPath(): void {
    this.interrupt();
    this.recoveryTimer ??= setTimeout(() => {
      this.recoveryTimer = null;
      this.drop(new ConnectionError(`The WebRTC connection did not recover within ${RECOVERY_TIMEOUT_MS} ms`));
    }, RECOVERY_TIMEOUT_MS);
  }

  private unavailable(error: ConnectionError): void {
    if (this.closed || this.opened) return;
    this.close();
    this.handlers.unavailable(error);
  }

  private drop(error: ConnectionError): void {
    if (this.closed) return;
    this.close();
    this.handlers.drop(error);
  }

  private clearTimer(name: 'connectTimer' | 'disconnectTimer' | 'recoveryTimer'): void {
    const timer = this[name];
    if (timer) clearTimeout(timer);
    this[name] = null;
  }
}
