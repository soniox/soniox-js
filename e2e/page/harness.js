// The in-browser side of the e2e tests. Tests call `h.configure(cfg)`, click #start, and read `h` back with
// page.evaluate(). It uses the built SDK (packages/client/dist/index.mjs) exactly as an application would.
import * as sdk from '/sdk/client.mjs';

const t0 = performance.now();
const now = () => Math.round(performance.now() - t0);
const wall = () => Date.now();

const h = {
  sdk,
  cfg: {},
  /** Every snapshot change and event, with the page time in ms. */
  log: [],
  grants: [],
  errors: [],
  conversation: null,
  context: null,
  mic: null,
  /** What the recorder heard. `ready` once it records, `error` if it cannot. */
  output: { chunks: [], frames: 0, firstFrame: null, ready: false, error: null },
  ready: true,
};
window.h = h;

window.addEventListener('error', (e) => h.errors.push(String(e.error ?? e.message)));
window.addEventListener('unhandledrejection', (e) => h.errors.push(`unhandled: ${String(e.reason)}`));

/**
 * cfg:
 *   contextRate      sample rate of the AudioContext the page passes to the SDK; null for the browser's default
 *   sdkContext       true: let the SDK create its own AudioContext (no output recording then)
 *   record           true: record what the SDK sends to the speakers, for h.takeOutput() (WebSocket only)
 *   mic              'tone' (default) | 'speech' (silence until h.say()) | 'deny' | 'none' (no device found)
 *   micHz            frequency of the microphone's tone, default 440
 *   micRate          sample rate of the context that makes the microphone's audio, null for the default
 *   options          more options of BrowserConversation (JSON only)
 *   ready            fields that the mock server adds to interaction_ready
 *   grantUrl         where get_grant asks for a grant: '/sessions' (the mock, default) or '/live/grant'
 *   transport        the live tier's transport, 'websocket' or 'webrtc'
 */
h.configure = (cfg) => {
  h.cfg = cfg ?? {};
  installMicrophone();
};

function installMicrophone() {
  const cfg = h.cfg;
  const mediaDevices = navigator.mediaDevices ?? {};
  Object.defineProperty(navigator, 'mediaDevices', { value: mediaDevices, configurable: true });
  mediaDevices.getUserMedia = async (constraints) => {
    h.log.push({ t: now(), type: 'getUserMedia', constraints });
    if (cfg.mic === 'deny') throw new DOMException('Permission denied', 'NotAllowedError');
    if (cfg.mic === 'none') throw new DOMException('Requested device not found', 'NotFoundError');
    // The tone comes from the SDK's own AudioContext when the page made it, so the stream shares its clock. A second
    // context (cfg.micRate, or a context that the SDK makes) brings browser effects that are not the SDK's:
    // - Two contexts drift, and the browser's MediaStream bridge between them now and then drops or repeats a
    //   render quantum. The tone's phase jumps, and a window of it measures weak (Chromium).
    // - Firefox loses the gain of a synthetic stream that it resamples between contexts: 0.3 arrives as 1.0.
    const micContext =
      h.context && cfg.micRate === undefined
        ? h.context
        : cfg.micRate
          ? new AudioContext({ sampleRate: cfg.micRate })
          : new AudioContext();
    const destination = new MediaStreamAudioDestinationNode(micContext, { channelCount: 1 });
    if (cfg.mic !== 'speech') {
      const oscillator = new OscillatorNode(micContext, { frequency: cfg.micHz ?? 440 });
      oscillator.connect(new GainNode(micContext, { gain: 0.3 })).connect(destination);
      oscillator.start();
    }
    await micContext.resume();
    h.mic = {
      context: micContext,
      stream: destination.stream,
      track: destination.stream.getAudioTracks()[0],
      destination,
    };
    return destination.stream;
  };
}

/**
 * Fetches speech from the live backend (pcm_s16le at 24 kHz) and plays it into the microphone. Resolves when it has
 * played. Needs cfg.mic 'speech' and a started conversation.
 */
h.say = async (text) => {
  const response = await fetch('/live/speech', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!response.ok) throw new Error(`speech: ${response.status} ${await response.text()}`);
  const bytes = await response.arrayBuffer();
  const pcm = new Int16Array(bytes);
  const { context, destination } = h.mic;
  const buffer = new AudioBuffer({ length: pcm.length, numberOfChannels: 1, sampleRate: 24000 });
  buffer.getChannelData(0).set(Float32Array.from(pcm, (v) => v / 0x8000));
  const source = new AudioBufferSourceNode(context, { buffer });
  source.connect(destination);
  h.log.push({ t: now(), type: 'say', text, seconds: buffer.duration });
  await new Promise((resolve) => {
    source.onended = resolve;
    source.start();
  });
};

/**
 * Connects every node that the SDK connects to the destination to the recorder as well. Returns the function that
 * loads the recorder. Call it once the SDK has loaded its worklets: WebKitGTK freezes the page when two addModule()
 * calls on a context overlap. On the WebSocket transport, start() resolves after the SDK loaded both; on WebRTC
 * it does not wait for them.
 */
function recordOutput(context) {
  const original = AudioNode.prototype.connect;
  const pending = [];
  let recorder = null;
  AudioNode.prototype.connect = function (destination, ...rest) {
    const result = original.call(this, destination, ...rest);
    if (destination === context.destination && this.context === context) {
      if (recorder) original.call(this, recorder);
      else pending.push(this);
    }
    return result;
  };
  return () =>
    context.audioWorklet
      .addModule('/recorder.worklet.js')
      .then(() => {
        recorder = new AudioWorkletNode(context, 'e2e-recorder', { numberOfOutputs: 0 });
        recorder.port.onmessage = ({ data }) => {
          if (h.output.firstFrame === null) h.output.firstFrame = data.frame;
          h.output.chunks.push(data.samples);
          h.output.frames += data.samples.length;
        };
        for (const node of pending) original.call(node, recorder);
        h.output.ready = true;
      })
      .catch((error) => {
        h.output.error = String(error);
        h.errors.push(`recorder: ${String(error)}`);
      });
}

function snapshotOf(conversation) {
  const s = conversation.getSnapshot();
  return {
    status: s.status,
    microphone_status: s.microphone_status,
    microphone_error: s.microphone_error ? `${s.microphone_error.name}: ${s.microphone_error.message}` : null,
    audio_running: s.audio_running,
    connection_health: s.connection_health,
    end: s.end ? { cause: s.end.cause, reason: s.end.reason ?? null } : null,
  };
}

/** The transcript items of the conversation, as {kind, text, state}. */
h.transcript = () =>
  (h.conversation?.getSnapshot().transcript ?? []).map((item) => ({
    kind: item.type,
    text: item.text ?? null,
    state: item.state ?? null,
  }));

h.snapshot = () => (h.conversation ? snapshotOf(h.conversation) : null);

/** Starts the conversation. Runs in the click handler of #start, so inside a user gesture. */
function start() {
  const cfg = h.cfg;
  let context;
  let loadRecorder = null;
  if (!cfg.sdkContext) {
    context = cfg.contextRate ? new AudioContext({ sampleRate: cfg.contextRate }) : new AudioContext();
    h.context = context;
    if (cfg.record) loadRecorder = recordOutput(context);
  }
  const conversation = new sdk.BrowserConversation({
    get_grant: async ({ signal, resume_interaction_id, initial_state }) => {
      const response = await fetch(cfg.grantUrl ?? '/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ready: cfg.ready, resume_interaction_id, initial_state, transport: cfg.transport }),
        signal,
      });
      if (!response.ok) throw new Error(`grant: ${response.status} ${await response.text()}`);
      const grant = await response.json();
      h.grants.push({ ...grant, resume_interaction_id });
      h.log.push({ t: now(), type: 'grant', id: grant.interaction_id });
      return grant;
    },
    ...(context && { audio_context: context }),
    ...cfg.options,
  });
  h.conversation = conversation;
  let last = '';
  conversation.subscribe(() => {
    const snapshot = snapshotOf(conversation);
    const key = JSON.stringify(snapshot);
    if (key === last) return;
    last = key;
    h.log.push({ t: now(), wall: wall(), type: 'snapshot', ...snapshot });
  });
  for (const event of ['error', 'ended', 'connection_health_change']) {
    conversation.on(event, (payload) =>
      h.log.push({
        t: now(),
        type: event,
        detail: payload instanceof Error ? `${payload.name}: ${payload.message}` : payload,
      })
    );
  }
  conversation.start().then(
    () => {
      h.log.push({ t: now(), type: 'started' });
      if (loadRecorder) loadRecorder();
    },
    (error) => h.log.push({ t: now(), type: 'start_failed', error: `${error.name}: ${error.message}` })
  );
}

document.getElementById('start').addEventListener('click', start);

/** The output that the recorder heard, as base64 of Float32 samples, with the context's rate. */
h.takeOutput = () => {
  const all = new Float32Array(h.output.frames);
  let offset = 0;
  for (const chunk of h.output.chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  let binary = '';
  const bytes = new Uint8Array(all.buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { rate: h.context?.sampleRate ?? null, firstFrame: h.output.firstFrame, base64: btoa(binary) };
};
