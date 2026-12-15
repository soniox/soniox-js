import { SonioxError } from '../../errors.js';
import type { InteractionTool } from '../../types/interactions.generated.js';

import { omnioUiTools } from './ui-eyes.js';

/** The names of the four UI tools: the only tools that a page may send. */
const UI_TOOL_NAMES: readonly string[] = omnioUiTools.map((tool) => tool.name);

/** The API's limit on `instructions` and the definitions of the tools together, in characters. */
export const INSTRUCTIONS_AND_TOOLS_LIMIT = 32_000;

/** The API's limit on the description of one tool, in characters. */
export const TOOL_DESCRIPTION_LIMIT = 1024;

/** The options of {@link mergeUiTools}. */
export type MergeUiToolsOptions = {
  /** The tools of the backend. A UI tool may not take the name of one. */
  tools?: readonly InteractionTool[] | undefined;
  /**
   * Which of the four UI tools the backend accepts, such as `['omnio_look', 'omnio_show']` for a page that Omnio only
   * looks at. A page sends no other tools: the backend defines its own tools itself.
   *
   * @defaultValue all four: `omnio_look`, `omnio_show`, `omnio_fill` and `omnio_act`
   */
  allow?: readonly string[] | undefined;
  /** The instructions of the interaction, which count toward the limit too. */
  instructions?: string | undefined;
  /** @defaultValue {@link INSTRUCTIONS_AND_TOOLS_LIMIT} */
  max_chars?: number | undefined;
};

/** A UI tool that the backend refused, such as a name that is not allowed. */
export class UiToolsError extends SonioxError {
  constructor(message: string) {
    super(message, 'invalid_ui_tools');
    this.name = 'UiToolsError';
  }
}

/** The characters that a tool counts toward the limit: its name, description and parameters. */
export function toolChars(tool: InteractionTool): number {
  if (tool.type !== 'function' && tool.type !== 'webhook') return 0;
  const t = tool as { name: string; description?: string; parameters?: unknown };
  return t.name.length + (t.description ?? '').length + JSON.stringify(t.parameters ?? {}).length;
}

/**
 * Checks the UI tools that a page sent with its grant request, and adds them to the backend's tools.
 *
 * The UI tools are the four tools `omnio_look`, `omnio_show`, `omnio_fill` and `omnio_act`, the same for every page:
 * the page answers them from its forms, actions and view. The backend still decides what it accepts:
 * - only `function` tools, which the page itself answers: never a webhook or an MCP server;
 * - only the four UI tools, or those of them that `allow` names: the backend defines any other tool itself;
 * - no name that a tool of the backend has, and no name twice;
 * - a description within the API's limit of {@link TOOL_DESCRIPTION_LIMIT} characters;
 * - the instructions and all tools together within the limit of the API.
 *
 * `createGrant` of `@soniox/node` calls it for `ui_tools`. A backend in another language does the same checks, then
 * appends the tools to `tools`.
 *
 * @throws {@link UiToolsError} With a message for the page's developer.
 */
export function mergeUiTools(ui_tools: unknown, options: MergeUiToolsOptions = {}): InteractionTool[] {
  const tools = [...(options.tools ?? [])];
  if (ui_tools === undefined || ui_tools === null) return tools;
  if (!Array.isArray(ui_tools)) throw new UiToolsError('`ui_tools` must be a list of tool definitions');
  const allow = options.allow ?? UI_TOOL_NAMES;
  const unknown = allow.filter((name) => !UI_TOOL_NAMES.includes(name));
  if (unknown.length > 0) {
    throw new UiToolsError(
      `\`allow_ui\` names ${unknown.map((n) => `"${n}"`).join(', ')}: it takes only the UI tools ${UI_TOOL_NAMES.join(', ')}`
    );
  }
  const names = new Set<string>();
  for (const tool of tools) {
    if ('name' in tool && typeof tool.name === 'string') names.add(tool.name);
    if (tool.type === 'mcp') names.add(tool.server_label);
  }
  for (const raw of ui_tools as unknown[]) {
    const tool = raw as { type?: unknown; name?: unknown; description?: unknown; parameters?: unknown };
    if (!tool || typeof tool !== 'object' || tool.type !== 'function') {
      throw new UiToolsError('A UI tool must be a `function` tool: the page answers it');
    }
    if (typeof tool.name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(tool.name)) {
      throw new UiToolsError(`Invalid UI tool name "${String(tool.name)}"`);
    }
    if (!UI_TOOL_NAMES.includes(tool.name)) {
      throw new UiToolsError(
        `"${tool.name}" is not a UI tool: only the Omnio UI tools are accepted; define your own tools on the server`
      );
    }
    if (!allow.includes(tool.name)) {
      throw new UiToolsError(`The UI tool "${tool.name}" is not allowed: \`allow_ui\` of createGrant leaves it out`);
    }
    if (names.has(tool.name)) throw new UiToolsError(`The UI tool "${tool.name}" has the name of another tool`);
    if (typeof tool.description !== 'string') throw new UiToolsError(`The UI tool "${tool.name}" needs a description`);
    if (tool.description.length > TOOL_DESCRIPTION_LIMIT) {
      throw new UiToolsError(
        `The description of the UI tool "${tool.name}" has ${tool.description.length} characters, more than the ` +
          `API's limit of ${TOOL_DESCRIPTION_LIMIT}`
      );
    }
    if (tool.parameters !== undefined && (typeof tool.parameters !== 'object' || tool.parameters === null)) {
      throw new UiToolsError(`The parameters of the UI tool "${tool.name}" must be a JSON Schema object`);
    }
    names.add(tool.name);
    const clean: Record<string, unknown> = {
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters ?? { type: 'object', properties: {} },
    };
    const timeout = (raw as { timeout_seconds?: unknown }).timeout_seconds;
    if (typeof timeout === 'number') clean.timeout_seconds = timeout;
    tools.push(clean as unknown as InteractionTool);
  }
  const max = options.max_chars ?? INSTRUCTIONS_AND_TOOLS_LIMIT;
  const total = (options.instructions ?? '').length + tools.reduce((n, t) => n + toolChars(t), 0);
  if (total > max) {
    throw new UiToolsError(
      `The instructions and tools take ${total} characters, more than the limit of ${max}. Send fewer UI tools.`
    );
  }
  return tools;
}
