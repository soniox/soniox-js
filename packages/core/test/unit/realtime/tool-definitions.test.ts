import { defineFunctionTool, toolHandlersFor } from '../../../src';
import type { InferJsonSchema, InteractionTool, InteractionWebhookTool } from '../../../src';

/** Compiles only when `A` and `B` are the same type. */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
function assertType<T extends true>(): T | void {}

describe('InferJsonSchema', () => {
  it('infers objects with required and optional properties', () => {
    type Args = InferJsonSchema<{
      type: 'object';
      properties: { id: { type: 'integer' }; text: { type: 'string' }; done: { type: 'boolean' } };
      required: readonly ['id', 'text'];
    }>;
    assertType<Equal<Args, { id: number; text: string; done?: boolean }>>();
  });

  it('infers enums, consts, arrays, nullable types and unions', () => {
    assertType<Equal<InferJsonSchema<{ type: 'string'; enum: readonly ['a', 'b'] }>, 'a' | 'b'>>();
    assertType<Equal<InferJsonSchema<{ const: 42 }>, 42>>();
    assertType<Equal<InferJsonSchema<{ type: 'array'; items: { type: 'number' } }>, number[]>>();
    assertType<Equal<InferJsonSchema<{ type: readonly ['string', 'null'] }>, string | null>>();
    assertType<
      Equal<InferJsonSchema<{ anyOf: readonly [{ type: 'string' }, { type: 'integer' }] }>, string | number>
    >();
    assertType<Equal<InferJsonSchema<{ type: 'object' }>, Record<string, unknown>>>();
    assertType<Equal<InferJsonSchema<{ format: 'date' }>, unknown>>();
  });

  it('infers nested objects', () => {
    type Args = InferJsonSchema<{
      type: 'object';
      properties: {
        items: { type: 'array'; items: { type: 'object'; properties: { sku: { type: 'string' } }; required: ['sku'] } };
      };
    }>;
    assertType<Equal<Args, { items?: { sku: string }[] }>>();
  });
});

describe('defineFunctionTool', () => {
  const setDone = defineFunctionTool({
    name: 'set_item_done',
    description: 'Tick an item off.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'integer' }, done: { type: 'boolean' } },
      required: ['id', 'done'],
    },
  });

  it('returns the tool with type function, ready for the tools of an interaction', () => {
    expect(setDone).toEqual({
      type: 'function',
      name: 'set_item_done',
      description: 'Tick an item off.',
      parameters: {
        type: 'object',
        properties: { id: { type: 'integer' }, done: { type: 'boolean' } },
        required: ['id', 'done'],
      },
    });
    expect('~args' in setDone).toBe(false);
    const tools: InteractionTool[] = [setDone];
    expect(tools).toHaveLength(1);
    assertType<Equal<typeof setDone.name, 'set_item_done'>>();
  });

  it('types the handlers of toolHandlersFor by the tools', async () => {
    const webhook: InteractionWebhookTool = {
      type: 'webhook',
      name: 'lookup',
      description: 'Look up.',
      parameters: { type: 'object' },
      url: 'https://example.com/lookup',
    };
    const remove = defineFunctionTool({
      name: 'remove_item',
      description: 'Remove an item.',
      parameters: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] },
    });
    const handlers = toolHandlersFor([setDone, remove, webhook], {
      set_item_done: (args) => {
        assertType<Equal<typeof args, { id: number; done: boolean }>>();
        return args.done ? 'done' : 'undone';
      },
      remove_item: ({ id }) => `removed ${id}`,
    });
    expect(Object.keys(handlers)).toEqual(['set_item_done', 'remove_item']);
    await expect(
      Promise.resolve(handlers.set_item_done({ id: 1, done: true }, {} as Parameters<typeof handlers.set_item_done>[1]))
    ).resolves.toBe('done');

    // @ts-expect-error A handler for each function tool is required.
    expect(() => toolHandlersFor([setDone, remove], { set_item_done: () => 'ok' })).toThrow(/remove_item/);
    toolHandlersFor([setDone], {
      set_item_done: () => 'ok',
      // @ts-expect-error No such tool.
      set_done: () => 'ok',
    });
    toolHandlersFor([setDone], {
      // @ts-expect-error The arguments of set_item_done have no `text`.
      set_item_done: ({ text }) => String(text),
    });
  });
});
