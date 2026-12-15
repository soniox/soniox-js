/**
 * A stand-in for Omnio's Interactions WebSocket, and the static server of the e2e harness page.
 *
 * The browser under test runs the real `@soniox/client` bundle against this server. The server speaks enough of the
 * Interactions WebSocket protocol for a `BrowserConversation`: it answers a join with `interaction_ready`, records
 * the user's audio and the client's messages, and sends Omnio's outputs when a test asks it to. Tests drive and
 * inspect it over HTTP:
 *
 *   POST /sessions                       create a session, returns a grant      body: { ready?: object }
 *   GET  /sessions/:id                   what the session received
 *   GET  /sessions/:id/pcm               the user's audio, raw pcm_s16le
 *   POST /sessions/:id/send              send a JSON message to the client      body: { message: object }
 *   POST /sessions/:id/agent-tone        send a whole output of a sine tone     body: see AgentTone
 *   POST /sessions/:id/drop              close the socket without a close frame
 *
 * With SONIOX_API_KEY set, it also serves the live tier's backend under /live (see live.ts).
 *
 * Run: npx tsx e2e/server/mock-omnio.ts   (PORT, default 4310)
 */
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';

import { WebSocketServer, type WebSocket } from 'ws';

import { liveBackend } from './live';

const ROOT = join(__dirname, '..', '..');
const PORT = Number(process.env.PORT ?? 4310);

const READY = {
  type: 'interaction_ready',
  input_format: 'pcm_s16le',
  input_sample_rate: 16000,
  input_num_channels: 1,
  output_sample_rate: 24000,
  output_format: 'pcm_s16le',
};

type Session = {
  id: string;
  ready: Record<string, unknown>;
  socket: WebSocket | null;
  connections: number;
  protocols: string[];
  /** JSON messages from the client, with the server's receive time in ms. */
  json: { at: number; message: Record<string, unknown> }[];
  pcm: Buffer[];
  pcmBytes: number;
  /** Receive time in ms and size of each binary message. */
  audio: { at: number; bytes: number }[];
  closed: { code: number; reason: string } | null;
};

const sessions = new Map<string, Session>();
const live = process.env.SONIOX_API_KEY ? liveBackend(process.env.SONIOX_API_KEY) : null;
let nextId = 1;

/** Static files of the harness, by URL path. Read on each request, so edits show without a restart. */
const STATIC: Record<string, { file: string; type: string }> = {
  '/': { file: 'e2e/page/index.html', type: 'text/html' },
  '/harness.js': { file: 'e2e/page/harness.js', type: 'text/javascript' },
  '/recorder.worklet.js': { file: 'e2e/page/recorder.worklet.js', type: 'text/javascript' },
  '/sdk/client.mjs': { file: 'packages/client/dist/index.mjs', type: 'text/javascript' },
};

/**
 * A page that sets `?csp=no-blob` gets a Content-Security-Policy without `blob:`, as some production sites do, so
 * that the SDK has to load its worklets another way.
 */
const CSP: Record<string, string> = {
  'no-blob': "default-src 'self'; script-src 'self' data:; connect-src 'self' ws: data:",
};

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function body(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

function send(session: Session, message: object): boolean {
  if (!session.socket || session.socket.readyState !== session.socket.OPEN) return false;
  session.socket.send(JSON.stringify(message));
  return true;
}

type AgentTone = {
  index: number;
  hz: number;
  seconds: number;
  amplitude?: number;
  /** The audio of one `agent_output_audio` message, in ms. */
  chunk_ms?: number;
  /** Whether to send `agent_output_end` after the audio. */
  end?: boolean;
};

/** Sends one output of Omnio: start, the tone as pcm_s16le at the output rate, and end. */
function sendTone(session: Session, tone: AgentTone): boolean {
  const rate = Number(session.ready.output_sample_rate ?? READY.output_sample_rate);
  const amplitude = tone.amplitude ?? 0.5;
  const total = Math.round(rate * tone.seconds);
  const chunk = Math.round((rate * (tone.chunk_ms ?? 100)) / 1000);
  if (!send(session, { type: 'agent_output_start', output_index: tone.index })) return false;
  for (let start = 0; start < total; start += chunk) {
    const n = Math.min(chunk, total - start);
    const pcm = Buffer.alloc(n * 2);
    for (let k = 0; k < n; k++) {
      const v = amplitude * Math.sin((2 * Math.PI * tone.hz * (start + k)) / rate);
      pcm.writeInt16LE(Math.round(v * 0x7fff), k * 2);
    }
    send(session, {
      type: 'agent_output_audio',
      output_index: tone.index,
      audio: pcm.toString('base64'),
      timestamps: null,
    });
  }
  if (tone.end !== false) send(session, { type: 'agent_output_end', output_index: tone.index });
  return true;
}

function summary(session: Session) {
  return {
    id: session.id,
    connections: session.connections,
    protocols: session.protocols,
    connected: session.socket !== null && session.socket.readyState === session.socket.OPEN,
    json: session.json,
    pcm_bytes: session.pcmBytes,
    audio: session.audio,
    closed: session.closed,
  };
}

const server = http.createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    const page = STATIC[url.pathname];
    if (req.method === 'GET' && page) {
      const headers: Record<string, string> = { 'content-type': page.type, 'cache-control': 'no-store' };
      const csp = CSP[url.searchParams.get('csp') ?? ''];
      if (csp && url.pathname === '/') headers['content-security-policy'] = csp;
      res.writeHead(200, headers);
      res.end(readFileSync(join(ROOT, page.file)));
      return;
    }

    if (req.method === 'POST' && url.pathname.startsWith('/live/')) {
      if (!live) return json(res, 503, { error: 'set SONIOX_API_KEY to run the live tier' });
      if (await live(url.pathname, await body(req), res)) return;
      return json(res, 404, { error: 'unknown live endpoint' });
    }

    if (req.method === 'POST' && url.pathname === '/sessions') {
      const { ready } = await body(req);
      const id = `e2e-${nextId++}`;
      sessions.set(id, {
        id,
        ready: { ...READY, interaction_id: id, ...(ready as object | undefined) },
        socket: null,
        connections: 0,
        protocols: [],
        json: [],
        pcm: [],
        pcmBytes: 0,
        audio: [],
        closed: null,
      });
      json(res, 200, {
        interaction_id: id,
        ws_url: `/ws/${id}`,
        temp_api_key: 'e2e-temp-key',
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
      });
      return;
    }

    const match = /^\/sessions\/([^/]+)(\/[a-z-]+)?$/.exec(url.pathname);
    const session = match ? sessions.get(match[1]!) : undefined;
    if (!match || !session) return json(res, 404, { error: 'no such session' });
    const action = match[2] ?? '';

    if (req.method === 'GET' && action === '') return json(res, 200, summary(session));
    if (req.method === 'GET' && action === '/pcm') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(Buffer.concat(session.pcm));
      return;
    }
    if (req.method === 'POST' && action === '/send') {
      const { message } = await body(req);
      return json(res, send(session, message as object) ? 200 : 409, {});
    }
    if (req.method === 'POST' && action === '/agent-tone') {
      return json(res, sendTone(session, (await body(req)) as unknown as AgentTone) ? 200 : 409, {});
    }
    if (req.method === 'POST' && action === '/drop') {
      session.socket?.terminate();
      return json(res, 200, {});
    }
    json(res, 404, { error: 'unknown action' });
  })().catch((error: unknown) => json(res, 500, { error: String(error) }));
});

const wss = new WebSocketServer({
  noServer: true,
  // The SDK sends the key as the second of the protocols ['soniox-api-key', key].
  handleProtocols: (protocols) => (protocols.has('soniox-api-key') ? 'soniox-api-key' : false),
});

server.on('upgrade', (req, socket, head) => {
  const match = /^\/ws\/([^/?]+)/.exec(req.url ?? '');
  const session = match ? sessions.get(match[1]!) : undefined;
  if (!session) {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    session.socket = ws;
    session.connections++;
    session.protocols = String(req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((p) => p.trim());
    session.closed = null;
    ws.on('message', (data, isBinary) => {
      const at = Date.now();
      if (isBinary) {
        const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        session.pcm.push(buffer);
        session.pcmBytes += buffer.length;
        session.audio.push({ at, bytes: buffer.length });
        return;
      }
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
      const message = JSON.parse(text) as Record<string, unknown>;
      session.json.push({ at, message });
      if (message.type === 'stop') {
        send(session, { type: 'interaction_ended', reason: 'client_stop', message: null });
        ws.close(1000);
      }
    });
    ws.on('close', (code, reason) => {
      if (session.socket === ws) session.closed = { code, reason: reason.toString() };
    });
    ws.send(JSON.stringify(session.ready));
  });
});

server.listen(PORT, () => {
  process.stdout.write(`mock Omnio on http://localhost:${PORT}\n`);
});
