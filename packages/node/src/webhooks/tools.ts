import { InteractionToolError } from '@soniox/core';

import type { InteractionWebhookTool } from '../types/public/interactions-wire.js';

import { signWebhookToolToken, verifyWebhookToolToken } from './token.js';

/**
 * Throw from a webhook tool handler for an expected failure. Omnio is told the
 * message: the response is `200 { error: message }`, because Omnio learns only the
 * status code of a failed webhook, never its body. Defined in `@soniox/core`.
 */
export { InteractionToolError };

/** The request headers: a plain object (Node, Express, Fastify) or a web `Headers`. */
export type WebhookRequestHeaders = Record<string, string | string[] | undefined> | Headers;

export type InteractionWebhookToolContext<C = string> = {
  name: string;
  /** What the token carried, for example a user id. */
  subject: C;
  /** From `X-Soniox-Interaction-Id`. */
  interaction_id: string | null;
  /** From `X-Soniox-Client-Reference-Id`. */
  client_reference_id: string | null;
};

export type InteractionWebhookToolDefinition<A = any, C = string> = {
  description: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
  /** Seconds Soniox waits for the response, 1 to 30. Defaults to 10 on the API. */
  timeout_seconds?: number | undefined;
  /**
   * Runs when Omnio calls the tool. A string, number, boolean or nothing becomes
   * `{ result }` with the value as text (`"ok"` for nothing); an object is the
   * response body as is. Throw {@link InteractionToolError} for an expected failure;
   * Omnio gets its message (see {@link InteractionToolError}).
   */
  handler: (args: A, context: InteractionWebhookToolContext<C>) => unknown;
};

export type InteractionWebhookToolsOptions<C = string> = {
  /**
   * HMAC key that signs the tokens, or several, newest first: tokens are
   * signed with the first, and a token signed with any of them is accepted.
   * Tokens live in the stored config of each interaction, and a resumed
   * interaction reuses them: to rotate the secret, put the new one first and
   * keep the old one until no interaction that may be resumed carries it.
   */
  secret: string | readonly string[];
  /** Encode and decode the subject in the token. Default: the subject is a string, used as is. */
  subject_codec?: { encode(subject: C): string; decode(encoded: string): C | null } | undefined;
  /** Token lifetime in seconds. Default `null`: tokens do not expire. */
  token_ttl_s?: number | null | undefined;
  /** Called with an error a handler throws that is not an {@link InteractionToolError}, before the 500. */
  on_error?: ((error: unknown, context: { name: string }) => void) | undefined;
};

export type InteractionWebhookToolsRequest = {
  name: string;
  headers: WebhookRequestHeaders;
  body: unknown;
};

export type InteractionWebhookToolsResponse = { status: number; body: unknown };

function header(headers: WebhookRequestHeaders, name: string): string | null {
  if (headers instanceof Headers) {
    return headers.get(name);
  }
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) {
      return (Array.isArray(value) ? value[0] : value) ?? null;
    }
  }
  return null;
}

/**
 * Webhook tools that run on the application's backend. Soniox calls the backend
 * directly, so the action does not pass through the client. Each interaction's
 * tool definitions carry a signed `Authorization` token naming the subject, so a
 * handler knows on whose behalf Omnio acts and nobody else can call the endpoint.
 *
 * @example
 * ```typescript
 * const webhooks = new InteractionWebhookTools(
 *   { lookup_order: { description: 'Look up an order', parameters: {...}, handler: async ({ id }, { subject }) => ... } },
 *   { secret: process.env.WEBHOOK_SECRET! }
 * );
 * const grant = await client.interactions.createGrant({
 *   ...config,
 *   tools: webhooks.definitions({ base_url: 'https://example.com', subject: user.id }),
 * });
 * // POST /webhooks/:name
 * const out = await webhooks.handle({ name, headers: req.headers, body: req.body });
 * ```
 */
export class InteractionWebhookTools<C = string> {
  private readonly tools: Record<string, InteractionWebhookToolDefinition<any, C>>;
  private readonly options: InteractionWebhookToolsOptions<C>;

  constructor(
    tools: Record<string, InteractionWebhookToolDefinition<any, C>>,
    options: InteractionWebhookToolsOptions<C>
  ) {
    const secrets = typeof options.secret === 'string' ? [options.secret] : options.secret;
    if (secrets.length === 0 || secrets.some((secret) => !secret)) {
      throw new Error('InteractionWebhookTools needs a non-empty secret, or a list of non-empty secrets.');
    }
    this.tools = tools;
    this.options = options;
  }

  /**
   * The tool definitions to create an interaction with. Each URL is
   * `${base_url}${path(name)}` (default path `/webhooks/<name>`), with a signed
   * `Authorization` header and `send_session_headers: true`.
   */
  definitions(options: {
    base_url: string;
    subject: C;
    path?: ((name: string) => string) | undefined;
  }): InteractionWebhookTool[] {
    const { base_url, subject, path = (name: string) => `/webhooks/${name}` } = options;
    const codec = this.options.subject_codec;
    const encode = (s: C) => (codec ? codec.encode(s) : String(s));
    const ttl = this.options.token_ttl_s;
    const secret = typeof this.options.secret === 'string' ? this.options.secret : this.options.secret[0]!;
    const token = signWebhookToolToken(encode(subject), secret, {
      ...(ttl != null && { expires_at: Math.floor(Date.now() / 1000) + ttl }),
    });
    const base = base_url.replace(/\/+$/, '');
    return Object.entries(this.tools).map(([name, tool]) => ({
      type: 'webhook' as const,
      name,
      description: tool.description,
      parameters: tool.parameters,
      url: `${base}${path(name)}`,
      headers: { Authorization: `Bearer ${token}` },
      send_session_headers: true,
      ...(tool.timeout_seconds !== undefined && { timeout_seconds: tool.timeout_seconds }),
    }));
  }

  /**
   * Verify the token and run the tool. Answers 401 for a missing, tampered or expired
   * token, 404 for an unknown tool, 200 `{ error }` for an {@link InteractionToolError},
   * 200 `{ result }` for a string, number, boolean or nothing (as text), 200 with the
   * object as is, and 500 for any other error.
   */
  async handle(request: InteractionWebhookToolsRequest): Promise<InteractionWebhookToolsResponse> {
    const { name, headers, body } = request;
    const verified = verifyWebhookToolToken(header(headers, 'authorization'), this.options.secret);
    const codec = this.options.subject_codec;
    const decode = (s: string) => (codec ? codec.decode(s) : (s as unknown as C));
    const subject = verified ? decode(verified.subject) : null;
    if (subject === null) {
      return { status: 401, body: { error: 'unauthorized' } };
    }
    const tool = Object.hasOwn(this.tools, name) ? this.tools[name] : undefined;
    if (!tool) {
      return { status: 404, body: { error: 'unknown_tool' } };
    }
    try {
      const result: unknown = await tool.handler(body ?? {}, {
        name,
        subject,
        interaction_id: header(headers, 'x-soniox-interaction-id'),
        client_reference_id: header(headers, 'x-soniox-client-reference-id'),
      });
      if (typeof result === 'object' && result !== null) {
        return { status: 200, body: result };
      }
      // A number or a boolean as text, as a function tool sends it.
      const text =
        typeof result === 'string'
          ? result
          : typeof result === 'number' || typeof result === 'boolean' || typeof result === 'bigint'
            ? String(result)
            : 'ok';
      return { status: 200, body: { result: text } };
    } catch (error) {
      if (error instanceof InteractionToolError) {
        return { status: 200, body: { error: error.message } };
      }
      this.options.on_error?.(error, { name });
      return { status: 500, body: { error: 'internal_error' } };
    }
  }

  /**
   * Web-standard adapter for `Request`/`Response` runtimes (Next.js route handlers,
   * Hono, Bun, Deno). The tool name is the last path segment unless `name` is given.
   */
  async fetch(request: Request, name?: string): Promise<Response> {
    const toolName = name ?? decodeURIComponent(new URL(request.url).pathname.split('/').filter(Boolean).pop() ?? '');
    let body: unknown = {};
    const text = await request.text();
    if (text.trim() !== '') {
      try {
        body = JSON.parse(text);
      } catch {
        return Response.json({ error: 'invalid_json' }, { status: 400 });
      }
    }
    const out = await this.handle({ name: toolName, headers: request.headers, body });
    return Response.json(out.body, { status: out.status });
  }
}
