import type { ConversationAppStateContent } from '../../types/interaction-helpers.js';

import { InteractionToolError } from './tools.js';

/** Who ran an action: Omnio with its tool, or the user, such as with a tap. */
export type OmnioActionSource = 'omnio' | 'user';

/** What Omnio is about to run, for the app's `confirm_action` hook. See {@link OmnioConfirm}. */
export type OmnioConfirmRequest = {
  /** `action` for an action of `voice.action()`, `control` for a control on the screen, such as a button. */
  kind: 'action' | 'control';
  /** The name of the action, or the id of the control. */
  name: string;
  label: string;
  /** The question of the action's `confirm`, when it is a string, such as "Submit the claim?". */
  question?: string | undefined;
  description?: string | undefined;
  /** The arguments that Omnio passes to the action. */
  args?: Record<string, unknown> | undefined;
};

/**
 * The app's own confirmation, such as a dialog that the user answers: `true` lets Omnio go on, `false` refuses.
 *
 * With the hook, the app's own question is the only one: for what is marked for confirmation (an action with
 * `confirm`, a control with `data-omnio-confirm`), Omnio runs it at once, without asking by voice first, and tells the
 * user to confirm on screen; the hook then asks the user. Without the hook, `confirm` is a rule for Omnio only: Omnio
 * asks by voice, and passes `confirmed: true` when it believes that the user said yes. Give the hook for anything that
 * must not happen without the user, such as a payment.
 */
export type OmnioConfirm = (request: OmnioConfirmRequest) => boolean | Promise<boolean>;

/**
 * What Omnio sees of an item marked for confirmation when the app asks the user itself, with its `confirm_action` hook.
 *
 * @internal
 */
export const ON_SCREEN = 'on screen: the app asks the user; run it at once, and tell the user to confirm on screen';

/**
 * Asks the app's hook, if there is one; refuses with an error for Omnio when the user declines.
 *
 * @internal
 */
export async function askToConfirm(hook: OmnioConfirm | undefined, request: OmnioConfirmRequest): Promise<void> {
  if (!hook) return;
  let ok = false;
  try {
    ok = (await hook(request)) === true;
  } catch {
    ok = false;
  }
  if (!ok) throw new InteractionToolError(`The user did not confirm "${request.label}". Do not try again unasked.`);
}

/**
 * An action of the app that both the user and Omnio can run, such as "Add to cart", "Choose seat" or "Submit claim".
 * See {@link OmnioActions.define}.
 */
export type OmnioActionDef<A extends Record<string, unknown> = Record<string, unknown>, R = unknown> = {
  /** The name of the action, such as `add_to_cart`: letters, digits, `_` and `-`. Omnio calls `omnio_act` with it. */
  name: string;
  /** What the action does, for Omnio, such as "Add a dish to the order". */
  description: string;
  /** The name of the action as the user sees it, such as "Add to cart". @defaultValue the `name` */
  label?: string | undefined;
  /**
   * The JSON Schema properties of the arguments, such as `{ dish: { type: 'string' } }`. Omnio passes them in `args` of
   * `omnio_act`; the action checks them first (`type`, `enum`, the items of a list, the properties of an object) and
   * tells Omnio what is wrong, so `run` gets only arguments that fit.
   */
  params?: Record<string, unknown> | undefined;
  /** The names of the required arguments. */
  required?: readonly string[] | undefined;
  /**
   * Whether the action can run now: `true`, or a reason that Omnio can tell the user, such as "The cart is empty".
   * Omnio sees the actions that cannot run, with their reasons, in the app state `actions`.
   */
  available?: (() => boolean | string) | undefined;
  /**
   * Runs the action, for a tap of the user and for a call of Omnio alike, so both take the same path through the
   * app's rules. `by` tells who ran it. Return what Omnio should know, such as the new total. Throw an `Error` with a
   * message for Omnio to refuse. `confirmed` is true when Omnio ran an action with `confirm` and the user said yes: to
   * Omnio, or to the app's `confirm_action` hook when the app has one.
   */
  run: (args: A, info: { by: OmnioActionSource; confirmed?: boolean | undefined }) => R | Promise<R>;
  /**
   * The event that tells Omnio about a run of the user, such as `"The user added Pizza"`. Return `false` for no event,
   * such as for a tap whose result the app state already shows.
   *
   * @defaultValue `The user did "<label>"`, with the arguments
   */
  tap_event?: ((args: A, result: R) => string | object | false) | false | undefined;
  /**
   * The user must say yes first. A string is the question, such as "Submit the claim?". Without the app's
   * `confirm_action` hook, this is a rule for Omnio: it asks by voice, and passes `confirmed: true`. With the hook, the
   * hook asks the user, such as with a dialog, and Omnio does not ask by voice first.
   */
  confirm?: boolean | string | undefined;
  /** How long Omnio waits for the result, in seconds. */
  timeout_seconds?: number | undefined;
};

/** @internal What the actions need from the conversation. */
export type OmnioActionsHost = {
  setAppState(name: string, content: ConversationAppStateContent): void;
  sendEvent(source: 'user', content: string | object): void;
  /** The app's confirmation of an action with `confirm`. */
  confirm?: OmnioConfirm | undefined;
};

const NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** A defined action and its run. See {@link OmnioActions.define}. */
export type OmnioAction<A extends Record<string, unknown> = Record<string, unknown>, R = unknown> = {
  readonly name: string;
  /** Runs the action for the user, such as from `onClick`, and tells Omnio with the tap event. */
  run(args?: A): Promise<R>;
  /** Whether the action can run now: `true` or the reason. */
  available(): true | string;
  /** Updates the definition, such as with a new `available` or `run` from the latest render. */
  update(def: Partial<OmnioActionDef<A, R>>): void;
  /** Removes the action. */
  remove(): void;
};

/**
 * The actions of the app: one run for the user's taps and Omnio's tool calls.
 *
 * An app that lets Omnio act usually writes each action twice: once for the button, and once for the tool, and then a
 * third time to tell Omnio when the user tapped. An action defined here has one `run` for both. A tap calls `run()`,
 * which tells Omnio with a user event; Omnio's `omnio_act` runs the same function, with `by: 'omnio'`, after the checks
 * of `available`, the arguments and `confirm`. While Omnio runs an action, `acting` is true, so that code that the action triggers can
 * tell Omnio's run from the user's.
 */
export class OmnioActions {
  private readonly host: OmnioActionsHost;
  private readonly actions = new Map<string, OmnioActionDef>();
  private lastState: string | undefined = 'null';
  private depth = 0;

  /** @internal Use `BrowserConversation.action()`. */
  constructor(host: OmnioActionsHost) {
    this.host = host;
  }

  /** True while Omnio runs an action, or presses a control with `omnio_act`. */
  get acting(): boolean {
    return this.depth > 0;
  }

  /** @internal Marks the time that Omnio acts, also for a press of `omnio_act`. */
  async asOmnio<T>(run: () => T | Promise<T>): Promise<T> {
    this.depth++;
    try {
      return await run();
    } finally {
      // A click handler that the action triggers may run in a later task: keep the mark for this turn of the loop.
      setTimeout(() => {
        this.depth--;
      }, 0);
    }
  }

  /** Defines an action, or replaces the action of the same name. */
  define<A extends Record<string, unknown> = Record<string, unknown>, R = unknown>(
    def: OmnioActionDef<A, R>
  ): OmnioAction<A, R> {
    if (!def || !NAME_PATTERN.test(def.name ?? '')) {
      throw new TypeError(`Invalid action name "${def?.name}": use 1 to 64 letters, digits, "_" or "-"`);
    }
    if (typeof def.run !== 'function') throw new TypeError(`The action "${def.name}" needs a run function`);
    if (typeof def.description !== 'string' || !def.description) {
      throw new TypeError(`The action "${def.name}" needs a description`);
    }
    this.actions.set(def.name, def as unknown as OmnioActionDef);
    this.refresh();
    const name = def.name;
    return {
      name,
      run: (args?: A) => this.runByUser(name, args ?? {}) as Promise<R>,
      available: () => this.availability(this.defOf(name)),
      update: (patch) => {
        const current = this.actions.get(name);
        if (!current) return;
        this.actions.set(name, { ...current, ...(patch as Partial<OmnioActionDef>), name });
        this.refresh();
      },
      remove: () => this.remove(name),
    };
  }

  /** Removes an action. */
  remove(name: string): void {
    if (this.actions.delete(name)) this.refresh();
  }

  /** What `omnio_look` shows of an action: what it does, its arguments, and whether it can run now. */
  describe(name: string): Record<string, unknown> {
    const def = this.defOf(name);
    const ok = this.availability(def);
    return {
      action: def.name,
      ...(def.label && { label: def.label }),
      does: def.description,
      ...(def.params && Object.keys(def.params).length > 0 && { args: def.params }),
      ...(def.required && def.required.length > 0 && { required: def.required }),
      ...(def.confirm && {
        confirm: this.host.confirm
          ? ON_SCREEN
          : typeof def.confirm === 'string'
            ? def.confirm
            : 'ask the user first, then pass confirmed: true',
      }),
      ...(ok !== true && { unavailable: ok }),
    };
  }

  /** The names of the actions. */
  names(): string[] {
    return Array.from(this.actions.keys());
  }

  /** Whether an action of that name is defined. */
  has(name: string): boolean {
    return this.actions.has(name);
  }

  /** Checks `available` of every action again, and updates the app state `actions`. */
  refresh(): void {
    const blocked: Record<string, string> = {};
    const available: string[] = [];
    for (const def of this.actions.values()) {
      const ok = this.availability(def);
      if (ok !== true) blocked[def.name] = ok;
      else available.push(signature(def));
    }
    const content: ConversationAppStateContent =
      this.actions.size > 0
        ? {
            ...(available.length > 0 && { available }),
            ...(Object.keys(blocked).length > 0 && { unavailable: blocked }),
          }
        : null;
    const json = JSON.stringify(content);
    if (json === this.lastState) return;
    this.lastState = json;
    this.host.setAppState('actions', content);
  }

  /**
   * Runs an action for Omnio, for `omnio_act`: checks that it can run now, its arguments and `confirm` first.
   *
   * @internal The conversation answers the tools with it.
   */
  async call(name: string, args: unknown): Promise<unknown> {
    const def = this.defOf(name);
    const input = { ...((args && typeof args === 'object' ? args : {}) as Record<string, unknown>) };
    const ok = this.availability(def);
    if (ok !== true) throw new InteractionToolError(ok);
    const confirmed = input.confirmed === true;
    delete input.confirmed;
    const problems = checkArgs(def, input);
    if (problems.length > 0) {
      throw new InteractionToolError(
        `"${def.name}" did not run: ${problems.join('; ')}. Call omnio_act with target "${def.name}" and args for ` +
          `${signature(def)}${hasNested(def) ? '; omnio_look at the action shows the whole schema' : ''}.`
      );
    }
    if (def.confirm) {
      const question = typeof def.confirm === 'string' ? def.confirm : undefined;
      // With the app's hook, the hook asks the user: Omnio does not ask by voice first.
      if (!confirmed && !this.host.confirm) {
        throw new InteractionToolError(
          `"${def.label ?? def.name}" needs the user's yes first${question ? ` ("${question}")` : ''}. Ask, then call again with confirmed: true.`
        );
      }
      await askToConfirm(this.host.confirm, {
        kind: 'action',
        name: def.name,
        label: def.label ?? def.name,
        question,
        description: def.description,
        args: input,
      });
    }
    try {
      const result = await this.asOmnio(() => def.run(input, { by: 'omnio', ...(def.confirm && { confirmed: true }) }));
      return result === undefined ? 'done' : result;
    } catch (error) {
      if (error instanceof InteractionToolError) throw error;
      // The message of a refusal is for Omnio.
      throw new InteractionToolError(error instanceof Error ? error.message : String(error));
    } finally {
      this.refresh();
    }
  }

  /** Stops: drops the actions and clears the app state. */
  stop(): void {
    this.actions.clear();
    this.refresh();
  }

  private defOf(name: string): OmnioActionDef {
    const def = this.actions.get(name);
    if (!def) throw new InteractionToolError(`No action "${name}".`);
    return def;
  }

  private availability(def: OmnioActionDef): true | string {
    if (!def.available) return true;
    let ok: boolean | string;
    try {
      ok = def.available();
    } catch (error) {
      ok = error instanceof Error ? error.message : 'not available now';
    }
    if (ok === true) return true;
    return typeof ok === 'string' && ok ? ok : 'not available now';
  }

  private async runByUser(name: string, args: Record<string, unknown>): Promise<unknown> {
    const def = this.defOf(name);
    const result = await def.run(args, { by: 'user' });
    this.refresh();
    if (def.tap_event !== false) {
      let event: string | object | false;
      try {
        event = def.tap_event
          ? def.tap_event(args, result)
          : `The user did "${def.label ?? def.name}"${Object.keys(args).length > 0 ? ` ${JSON.stringify(args)}` : ''}.`;
      } catch {
        event = false;
      }
      if (event !== false) this.host.sendEvent('user', event);
    }
    return result;
  }
}

type Schema = {
  type?: unknown;
  enum?: unknown[];
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: readonly string[];
  additionalProperties?: unknown;
};

const isEmptyArg = (value: unknown) => value === undefined || value === null || value === '';

/**
 * Checks the arguments of a call of Omnio against `params` and `required`, in place: a number or a yes/no given as
 * text, and an option in another case, become what the schema says. Returns what is wrong, by the path of the argument,
 * such as `items[1].size must be one of normal|large`; nothing when the call fits.
 */
function checkArgs(def: OmnioActionDef, input: Record<string, unknown>): string[] {
  const problems: string[] = [];
  const params = def.params ?? {};
  const missing = (def.required ?? []).filter((arg) => isEmptyArg(input[arg]));
  if (missing.length > 0) problems.push(`missing ${missing.join(', ')}`);
  for (const [name, value] of Object.entries(input)) {
    if (!(name in params)) {
      problems.push(
        `no argument "${name}"${Object.keys(params).length > 0 ? ` (it takes ${Object.keys(params).join(', ')})` : ' (it takes none)'}`
      );
      continue;
    }
    if (isEmptyArg(value) && !(def.required ?? []).includes(name)) {
      delete input[name];
      continue;
    }
    input[name] = checkValue(params[name] ?? {}, value, name, problems);
  }
  return problems;
}

/** Checks one value against its schema; returns the value, coerced where that is safe. */
function checkValue(schema: Schema, value: unknown, path: string, problems: string[]): unknown {
  if (value === undefined || value === null) return value;
  let v: unknown = value;
  const type = typeof schema.type === 'string' ? schema.type : undefined;
  if ((type === 'number' || type === 'integer') && typeof v === 'string' && v.trim() !== '' && !isNaN(Number(v))) {
    v = Number(v);
  }
  if (type === 'boolean' && (v === 'true' || v === 'false')) v = v === 'true';
  const fits =
    type === undefined ||
    (type === 'string' && typeof v === 'string') ||
    (type === 'number' && typeof v === 'number' && isFinite(v)) ||
    (type === 'integer' && typeof v === 'number' && Number.isInteger(v)) ||
    (type === 'boolean' && typeof v === 'boolean') ||
    (type === 'array' && Array.isArray(v)) ||
    (type === 'object' && typeof v === 'object' && !Array.isArray(v));
  if (!fits) {
    problems.push(
      `${path} must be ${type === 'array' ? 'a list' : type === 'integer' ? 'a whole number' : `a ${type}`}`
    );
    return v;
  }
  if (Array.isArray(schema.enum)) {
    const hit = schema.enum.find((o) => o === v || String(o).toLowerCase() === String(v).toLowerCase());
    if (hit === undefined) {
      problems.push(`${path} must be one of ${schema.enum.map(String).join('|')}, not ${JSON.stringify(v)}`);
      return v;
    }
    v = hit;
  }
  if (type === 'array' && schema.items) {
    return (v as unknown[]).map((item, i) => checkValue(schema.items as Schema, item, `${path}[${i}]`, problems));
  }
  if (type === 'object' && schema.properties) {
    const obj = { ...(v as Record<string, unknown>) };
    const missing = (schema.required ?? []).filter((key) => isEmptyArg(obj[key]));
    if (missing.length > 0) problems.push(`${path} needs ${missing.join(', ')}`);
    for (const [key, item] of Object.entries(obj)) {
      const sub = schema.properties[key];
      if (!sub) {
        if (schema.additionalProperties === false) {
          problems.push(`${path} has no "${key}" (it takes ${Object.keys(schema.properties).join(', ')})`);
        }
        continue;
      }
      obj[key] = checkValue(sub, item, `${path}.${key}`, problems);
    }
    return obj;
  }
  return v;
}

/** Whether an argument is a list of objects or an object: its signature does not show their fields. */
function hasNested(def: OmnioActionDef): boolean {
  return Object.values(def.params ?? {}).some((s) => {
    const schema = (s ?? {}) as Schema;
    return schema.type === 'object' || (schema.type === 'array' && schema.items?.type === 'object');
  });
}

/**
 * An action with its arguments, as Omnio sees it in the app state: `confirm_step(step: 1|2|3)`, with `?` after an
 * optional one, so that it calls the action right without looking first.
 */
function signature(def: OmnioActionDef): string {
  const params = Object.entries(def.params ?? {});
  if (params.length === 0) return def.name;
  const required = new Set(def.required ?? []);
  const args = params.map(([name, schema]) => {
    const s = (schema ?? {}) as { type?: unknown; enum?: unknown[]; items?: { enum?: unknown[] } };
    const kind = Array.isArray(s.enum)
      ? s.enum.map(String).join('|')
      : s.type === 'array'
        ? `list${Array.isArray(s.items?.enum) ? ` of ${s.items.enum.map(String).join('|')}` : ''}`
        : typeof s.type === 'string'
          ? s.type === 'integer'
            ? 'number'
            : s.type
          : 'value';
    return `${name}${required.has(name) ? '' : '?'}: ${kind}`;
  });
  return `${def.name}(${args.join(', ')})`;
}
