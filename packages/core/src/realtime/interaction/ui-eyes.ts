import { defineFunctionTool } from './tools.js';

/**
 * The `function` tool with which Omnio looks at the UI: the parts of the screen, a form and its fields, a list, an
 * action and its arguments, the places of the app. The app state holds only a short status; Omnio looks for the rest
 * when it needs it, so the UI can be of any size and change during the call. The page answers from what it shows now.
 */
export const omnioLookTool = defineFunctionTool({
  name: 'omnio_look',
  description:
    'Inspect the UI. Omit target for the current place, forms, actions and items in view. Use exact IDs from app ' +
    'state or tool results. Never guess IDs. Look up missing details and refresh them when app state changes.',
  parameters: {
    type: 'object',
    properties: {
      target: {
        type: 'string',
        minLength: 1,
        description:
          'ID of a form, group, field, action, item or place. Inspect a form for field names, types, options, values and errors.',
      },
      page: { type: 'integer', minimum: 1, description: 'List page, starting at 1.' },
    },
    additionalProperties: false,
  },
});

/**
 * The `function` tool with which Omnio acts for the user: a button or a control of the screen, or an action of the
 * app. An action that needs the user's yes takes `confirmed: true`.
 */
export const omnioActTool = defineFunctionTool({
  name: 'omnio_act',
  description:
    'Run an available action from app state "actions" or press a control in "view". Use omnio_look for unknown ' +
    'arguments. If confirm says "on screen", run the action and direct the user to confirm there. Otherwise, ask first ' +
    'when confirm is true or the tool requests confirmation. Check the result before reporting success.',
  parameters: {
    type: 'object',
    properties: {
      target: { type: 'string', minLength: 1, description: 'Action or control ID.' },
      args: { type: 'object', description: 'Arguments as declared by the action.' },
      confirmed: {
        type: 'boolean',
        description:
          'Pass true only after the user confirms this exact action and its details in the conversation. Omit for "on screen".',
      },
    },
    required: ['target'],
    additionalProperties: false,
  },
});

/**
 * The `function` tool with which Omnio shows the user an item of the app, such as "show me the pricing", and points
 * it out on request. On the web it scrolls to the element, and outlines it with `point`; other platforms do what fits,
 * such as a pan, a change of screen, a turn of the camera or a gesture. The browser conversation answers it for the
 * regions of `BrowserConversation.regions`, and opens the places of `regions.setNavigation()`.
 */
export const omnioShowTool = defineFunctionTool({
  name: 'omnio_show',
  description:
    'Navigate to a place with target or show items with targets. Use exactly one. As you ask about fields, show them ' +
    'with point: true. If some items are already in view, others may be skipped. Show a skipped item from not_shown ' +
    'alone using targets.',
  parameters: {
    type: 'object',
    properties: {
      target: {
        type: 'string',
        minLength: 1,
        description: 'Place ID for navigation only. Omit point and focus.',
      },
      targets: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        minItems: 1,
        uniqueItems: true,
        description: '1–8 item IDs from app state "view" or omnio_look. Use an array even for one item.',
        maxItems: 8,
      },
      point: { type: 'boolean', description: 'Briefly highlight the items. Defaults to false.' },
      focus: { type: 'boolean', description: 'Place the cursor in one editable field for typing. Defaults to false.' },
    },
    additionalProperties: false,
  },
});

/**
 * The `function` tool with which Omnio fills a form: several fields at once, a fix of letters, or an undo. The page
 * answers it for the forms of `BrowserConversation.form()` (by their schema and rules) and the forms that it connects
 * from the DOM (`connectForm`, `data-omnio-form`).
 */
export const omnioFillTool = defineFunctionTool({
  name: 'omnio_fill',
  description:
    'Fill a form the user sees. Enter complete, unambiguous values as soon as the user gives them. Batch values given ' +
    'together. Use exactly one of values, fix or undo. Keep manual entries unless the user asks to change them. Never ' +
    'fill passwords or payment details.',
  parameters: {
    type: 'object',
    properties: {
      target: { type: 'string', minLength: 1, description: 'Form ID. Required if multiple forms are open.' },
      values: {
        type: 'object',
        minProperties: 1,
        description:
          'Map field names from omnio_look or fill results to values. Use listed options, true/false for yes/no, ' +
          'YYYY-MM-DD for dates, arrays for multiple choices and "" to clear. List indices start at 1, e.g. ' +
          'travelers.2.last_name.',
      },
      replace_user_values: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        minItems: 1,
        uniqueItems: true,
        description: 'Names of manually entered fields the user explicitly asked you to overwrite with values.',
      },
      fix: {
        type: 'object',
        description:
          'Replace letters or digits within one field. To change Nowak to Novak, use ' +
          '{"field":"last_name","find":"w","replace_with":"v"}.',
        properties: {
          field: { type: 'string', minLength: 1, description: 'Field name.' },
          find: { type: 'string', minLength: 1, description: 'Existing text to replace. Choose a unique match.' },
          replace_with: { type: 'string', description: 'Replacement text only.' },
        },
        required: ['field', 'find', 'replace_with'],
        additionalProperties: false,
      },
      undo: { type: 'boolean', description: 'Revert your last fill on this form.', enum: [true] },
    },
    additionalProperties: false,
  },
});

/**
 * The four UI tools, the same for every page: `omnio_look` to see the UI, `omnio_show` to bring something into view
 * and point at it, `omnio_fill` to fill a form, and `omnio_act` to run an action or press a button. The page answers
 * them from what it shows at the moment of the call, so the backend can list them once for every page: a backend
 * without `ui_tools` from the page adds these to the `tools` of the interaction.
 */
export const omnioUiTools = [omnioLookTool, omnioShowTool, omnioFillTool, omnioActTool] as const;
