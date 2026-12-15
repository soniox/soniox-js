import { SonioxError } from '../../errors.js';
import type {
  ConversationToolCallContext,
  ConversationToolHandler,
  ConversationToolHandlers,
  InferJsonSchema,
  ToolHandlersFor,
  TypedFunctionTool,
} from '../../types/interaction-helpers.js';
import type { InteractionTool } from '../../types/interactions.generated.js';
import type { InteractionToolResultOutcome } from '../../types/interactions.js';

/**
 * An error that a tool handler throws to report a failure to Omnio.
 *
 * Omnio gets the message of the error, so it can tell the user what went wrong. For a `function` tool,
 * the call is marked as failed. For a webhook tool, the endpoint answers 200 `{ "error": <message> }`,
 * so the call is marked as successful (`status: ok`), even though Omnio reads it as an error.
 *
 * When a tool handler throws any other error, the SDK reports only a generic failure to Omnio, and
 * keeps the details of the error out of the conversation.
 *
 * @see {@link https://docs.soniox.com/omnio/tools | Tools}
 */
export class InteractionToolError extends SonioxError {
  constructor(message: string) {
    super(message, 'tool_error');
    this.name = 'InteractionToolError';
  }
}

/**
 * Returns the handler of a tool, or `undefined` when the handlers have none. The function calls a lookup
 * function with the name, and reads an object only by its own properties.
 */
export function findToolHandler(handlers: ConversationToolHandlers, name: string): ConversationToolHandler | undefined {
  if (typeof handlers === 'function') return handlers(name);
  return Object.prototype.hasOwnProperty.call(handlers, name) ? handlers[name] : undefined;
}

/**
 * Returns the tool handlers unchanged, with the types of their arguments.
 *
 * The function gives each handler its `(args, call)` types when the application builds the handlers
 * apart from the option that takes them, such as the `tool_handlers` option of a {@link Conversation}.
 * Without type arguments, `args` has the type `any` unless a handler annotates it. With type arguments,
 * TypeScript checks the arguments of each tool.
 *
 * @example
 * ```typescript
 * const handlers = defineToolHandlers({
 *   end_call: (_args, call) => { call.stopAfterPlayback(); return 'ok'; },
 *   open_page: (args: { id: string }) => { router.push(`/pages/${args.id}`); },
 * });
 * // Or with the arguments of each tool:
 * const typed = defineToolHandlers<{ open_page: { id: string } }>({
 *   open_page: ({ id }, call) => (call.signal.aborted ? 'cancelled' : open(id)),
 * });
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function defineToolHandlers<A extends Record<string, unknown> = Record<string, any>>(handlers: {
  [K in keyof A]: ConversationToolHandler<A[K]>;
}): { [K in keyof A]: ConversationToolHandler<A[K]> } {
  return handlers;
}

/**
 * Defines a `function` tool, and infers the type of its arguments from its
 * `parameters`.
 *
 * The function returns the tool with `type: 'function'`, ready for the `tools`
 * of an interaction. The compiler infers the type of the arguments from the
 * JSON Schema in `parameters`, as {@link InferJsonSchema} describes, so the
 * schema must be written as a literal in the call. The backend and the client
 * can share one module of tool definitions: the backend sends the tools when
 * it creates the interaction, and the client builds the handlers with
 * {@link toolHandlersFor}.
 *
 * The function does not validate the schema, and does not check the
 * arguments at run time.
 *
 * @example
 * ```typescript
 * export const setDone = defineFunctionTool({
 *   name: 'set_item_done',
 *   description: 'Tick an item off as done, or untick it.',
 *   parameters: {
 *     type: 'object',
 *     properties: { id: { type: 'integer' }, done: { type: 'boolean' } },
 *     required: ['id', 'done'],
 *   },
 * });
 * // args: { id: number; done: boolean }
 * const handlers = toolHandlersFor([setDone], { set_item_done: (args) => markDone(args.id, args.done) });
 * ```
 */
export function defineFunctionTool<const N extends string, const P extends Record<string, unknown>>(tool: {
  name: N;
  description: string;
  parameters: P;
  timeout_seconds?: number | undefined;
}): TypedFunctionTool<N, InferJsonSchema<P>> {
  return { ...tool, type: 'function' };
}

/**
 * Returns the tool handlers of the `function` tools of a list of tools,
 * typed by the tools.
 *
 * The compiler requires one handler for each `function` tool of the list,
 * and rejects a handler whose name is not one of them. Each handler receives
 * the arguments with the type that {@link defineFunctionTool} inferred, or
 * `unknown` for a `function` tool defined otherwise. The webhook tools and
 * MCP servers of the list need no handler.
 *
 * @param tools - The tools of the interaction, as the backend sends them.
 * @param handlers - The handler of each `function` tool, by name.
 * @returns The handlers, for the `tool_handlers` option of a conversation.
 * @throws {TypeError} If a `function` tool of the list has no handler.
 */
export function toolHandlersFor<const Tools extends readonly InteractionTool[]>(
  tools: Tools,
  handlers: NoInfer<ToolHandlersFor<Tools>>
): ToolHandlersFor<Tools> {
  const missing = tools
    .filter((tool) => tool.type === 'function')
    .map((tool) => (tool as { name: string }).name)
    .filter((name) => typeof (handlers as Record<string, unknown>)[name] !== 'function');
  if (missing.length > 0) {
    throw new TypeError(`No tool handler for the function tool(s): ${missing.join(', ')}`);
  }
  return handlers;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

/** The `error` of the tool result when a tool handler throws an error other than an {@link InteractionToolError}. */
export const TOOL_FAILED_MESSAGE = 'The tool failed.';

/**
 * Runs a `function` tool call, and returns the outcome for the tool result.
 *
 * The function parses the arguments as JSON, and takes empty arguments as `{}`. It returns `{ error }`
 * with a message when no handler exists for the tool, or when the arguments are not valid JSON. It then
 * calls the handler, and converts the return value: a string as it is, `undefined`, `null` or a value
 * without a JSON form as `"ok"`, and any other value as JSON. When the handler throws an
 * {@link InteractionToolError}, the function returns `{ error }` with the message of the error. When the
 * handler throws any other error, the conversion to JSON throws, or a lookup function of `handlers`
 * throws, the function calls `on_failure` with the error, and returns `{ error }` with
 * {@link TOOL_FAILED_MESSAGE}. The promise never rejects.
 *
 * @internal
 */
export async function runToolCall(
  handlers: ConversationToolHandlers,
  call: ConversationToolCallContext,
  rawArguments: string,
  on_failure?: (error: Error) => void
): Promise<InteractionToolResultOutcome> {
  let handler: ConversationToolHandler | undefined;
  try {
    handler = findToolHandler(handlers, call.name);
  } catch (error) {
    on_failure?.(error instanceof Error ? error : new Error(String(error)));
    return { error: TOOL_FAILED_MESSAGE };
  }
  if (!handler) return { error: `This client has no handler for the tool "${call.name}".` };

  let args: unknown;
  try {
    args = rawArguments.trim() ? JSON.parse(rawArguments) : {};
  } catch (error) {
    return { error: `Invalid arguments: ${messageOf(error)}` };
  }

  try {
    const result = await handler(args, call);
    if (typeof result === 'string') return { result };
    if (result === undefined || result === null) return { result: 'ok' };
    const json = JSON.stringify(result) as string | undefined;
    return json === undefined ? { result: 'ok' } : { result: json };
  } catch (error) {
    if (error instanceof InteractionToolError) return { error: error.message };
    const failure = error instanceof Error ? error : new Error(String(error));
    on_failure?.(failure);
    return { error: TOOL_FAILED_MESSAGE };
  }
}
