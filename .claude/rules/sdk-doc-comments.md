---
paths:
  - packages/core/src/realtime/interaction.ts
  - packages/core/src/realtime/interaction/**
  - packages/core/src/types/interactions.ts
  - packages/core/src/types/interaction-helpers.ts
  - packages/client/src/conversation.ts
  - packages/client/src/audio/agent-player.ts
  - packages/client/src/audio/interaction-audio.ts
  - packages/client/src/audio/pcm-microphone.ts
  - packages/node/src/async/interactions.ts
  - packages/node/src/realtime/connect-conversation.ts
  - packages/node/src/types/public/interactions.ts
  - packages/react/src/use-conversation.ts
  - packages/react/src/use-conversation-state.ts
  - packages/react/src/conversation-context.ts
---

# Writing doc comments in the Interactions SDK

These rules apply to every TSDoc comment (`/** … */`) in the hand-written source of the Interactions SDK: the session, the conversation, the audio helpers, the React hooks and their types. They apply to public and private members alike: a private comment is read by the next maintainer, and must be as clear as a public one.

The rules do not apply yet to the speech-to-text and text-to-speech code, or to code that the Interactions SDK shares with it, such as the React context and the plain microphone. The rules do not apply to `*.generated.ts` files. Those files are generated from the API specifications, and the writer must edit the specification or the generator instead.

The rules adapt the rules of the Interactions API specifications (`docs/.claude/rules/interactions-specs.md`) to a library. A specification describes a protocol between a client and a server. A doc comment describes a contract between the SDK and the application that calls it: the conditions the application must meet before a call, and the outcome the SDK guarantees after it.

## Express full thoughts

The writer must write complete sentences, and must not compress a rule into a fragment, a label, a parenthetical list or a chain of colons.

- Write "The conversation must be in the `idle` or `ended` state when the application calls this method.", not "Unless idle or ended."
- Write "If the factory throws, or the connection fails before the server sends `interaction_ready`, the conversation ends with the cause `error`.", not "A start that fails (`connect` throws, the connection fails) ends …".
- Write "The session sends `stop`, and then waits at most 5 seconds for `interaction_ended`.", not "`stop`, then `interaction_ended` (5 s at most)."
- Write "An error that a listener throws does not end the conversation. The conversation reports the error as a `warning` event.", not "An error thrown by a listener is a problem the conversation goes on after."

Write units in words: "milliseconds", "seconds", "bytes". Write numbers as digits.

### The summary sentence

The first sentence of a comment is the summary. TypeDoc and editors show it alone in lists and in hovers, so it must make sense without the rest of the comment.

- **Methods and functions**: a verb in the third person, with the documented object as the implied subject. Write "Starts a conversation on its first connection.", not "Start a conversation …" or "Moves to a terminal state, once."
- **Properties, fields, options and types**: a noun phrase that names the value. Write "The `interaction_ready` message of the latest connection.", not "Holds the ready message."
- **Events**: a sentence that states when the object emits the event. Write "The session emits this event for every JSON message it sends, including `create` and `resume`.", not "Every JSON message the session sent."
- **Boolean properties and options**: state the meaning of `true`. Write "Whether the session has received `interaction_ready`.", or "If `true`, the conversation …".

The summary sentence is the one exception to the full-sentence rule: it can omit the subject. Every other sentence must be complete.

## Name the actors

Every sentence that describes an action must name the party that acts. The parties are:

- **the application**: the code that uses the SDK. Write "the application", not "you", "your app", "the caller" or "the consumer". Imperatives addressed to the reader ("Call …", "Report …") are not allowed; state an obligation of the application instead.
- **the user**: the human talking to Omnio. Write "the user", not "the person", "the caller" or "the speaker".
- **Omnio**: the agent that the server runs. Omnio speaks, decides and calls tools.
- **the server**: the Soniox server at the other end of the connection.
- **the SDK objects**: the session, the conversation, the player, the microphone, the hook. Unlike messages, these objects act: "The session sends `stop`.", "The conversation holds the user's audio until the new connection is ready."
- **the backend**: the application's own server, which creates interactions over REST and issues grants. Never call it "the server".

Messages, events, errors, fields, options and tool calls are not actors. The writer must not attribute actions to them, and must not use the passive voice to hide the actor.

- Write "The session rejects the promise with the error.", not "Pending promises settle."
- Write "The server sends `interaction_ended`.", not "`interaction_ended` arrives."
- Write "The conversation ignores a tool result for a call that it has already ended.", not "A late tool result is ignored."

A promise resolves and rejects; these verbs are the standard JavaScript terms, and the writer can use them with the promise as the subject: "The promise resolves with the `interaction_ended` message."

## Keep objects, states and values apart

An object has a state; it is not its state. The writer must not equate an object with a value of one of its properties, and must not use a value as an adjective of the object.

- Write "the session is in the `error` state", not "the session is `error`" or "the session is errored".
- Write "the session is in a terminal state", not "the session is terminal".
- Write "the session moves to the `ending` state", not "the session moves to `ending`" or "the session becomes `ending`".
- Write "the conversation is in the `live` state", not "the conversation is live", even when the property is named `status`. The comments call every value of a lifecycle property a state, and name the property only when the application reads it: "The `status` property of the conversation holds its state."

The same holds for other values. Write "an error of the type `StateError`" or "a `StateError`", not "the error is `StateError`"; write "an end with the cause `server`", not "the end is `server`".

## State obligations in normative language

The writer must state the obligations of the application, the guarantees of the SDK and the behavior of the server with the same verbs as the specifications:

- **must**: the application has to do this for the SDK to work. "The application must report the final playback positions before it calls `stop()`."
- **should**: the recommended behavior. "The application should call `dispose()` when it no longer needs the conversation."
- **can** and **may**: an option the application has, or a behavior the SDK or the server reserves. "The application can call `stop()` more than once." "The server may end the interaction at any time."
- **will** and the present tense: the behavior of the SDK and the server. "The session emits `state_change` before it resolves the promise."

## Document the contract of a method

A method whose outcome depends on state, or that has effects beyond its return value, must document its contract in four parts, in this order. A method whose contract is trivial, such as a getter, needs only the summary sentence.

1. **The summary sentence**, as above.
2. **Preconditions**: the state the object must be in, and the conditions the arguments must meet. Write each precondition as a sentence with "must", and give a matching `@throws` tag for each precondition the method checks.
3. **Effects**: the state transitions, the messages sent, the events emitted, in the order the SDK performs them. State whether the method waits for the server, and for how long at most.
4. **Postconditions**: the state of the object after the returned promise resolves, and after it rejects. Each outcome gets its own sentence or paragraph: "When the promise resolves, …", "When the promise rejects, …".

Then come the block tags, in this order: `@param`, `@returns`, `@throws`, `@defaultValue`, `@example`, `@see`.

- `@returns` names the value and when the method returns it: "@returns The `interaction_ended` message, after the server has sent it."
- `@throws` names the error type, and then the condition as a sentence that starts with "If": "@throws {@link StateError} If the session is in a state other than `ready`." For a method that returns a promise, `@throws` describes the reasons the promise rejects.
- Each failure must state its exact consequences: the final state of the object, the events it emits, and whether the application can call the method again.

A sample of a full contract, from `InteractionSession.stop()`:

```ts
/**
 * Ends the interaction.
 *
 * The session must be in the `ready` state. If an earlier call of this method
 * has moved the session to the `ending` state, the method returns the promise
 * of that call, in any state.
 *
 * The session moves to the `ending` state and sends
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#stop | stop}.
 * The server then sends its remaining messages, followed by
 * {@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ended | interaction_ended}.
 * The session waits for `interaction_ended` without a time limit; the
 * application can call {@link InteractionSession.close} to stop waiting. The
 * application must report the final playback positions before it calls this
 * method, because the server records the part of each output that the user
 * heard from the last reported position.
 *
 * When the promise resolves, the session is in the `ended` state, and the
 * session has closed the connection.
 *
 * When the promise rejects, the session is in the `error` or `cancelled`
 * state. The session has emitted an `error` event, unless the application
 * called `close()`. In every case the session is in a terminal state, and the
 * application must create a new session to continue the conversation.
 *
 * @returns The `interaction_ended` message.
 * @throws {@link StateError} If the session is in a state other than `ready`
 *   and no earlier call has moved it to the `ending` state, or if the
 *   application calls `close()` before the server sends `interaction_ended`.
 * @throws {@link ConnectionError} If the session cannot send `stop`, or if the
 *   connection closes or fails before the server sends `interaction_ended`.
 * @throws {@link InteractionServerError} If the server sends an `error` message
 *   before `interaction_ended`.
 * @throws {@link AbortError} If the signal of the session aborts before the
 *   server sends `interaction_ended`.
 */
```

State a missing time limit as explicitly as a limit: "The session waits for `interaction_ended` without a time limit."

## Document the code as it behaves, and report bugs

The writer must derive every claim from the code, and must not copy it from an earlier comment. When the code behaves in a way that looks unintended, the writer must not document that behavior as part of the contract: the writer leaves the case out of the comment, and reports the case to the maintainers.

## Represent state machines as transition tables

The writer must describe a state machine (a type such as `InteractionSessionState` or `ConversationStatus`) with a Markdown transition table, and not with ASCII arrows.

The table follows UML state machine semantics: each row is one transition, written as _source state_, _trigger_, _guard_, _target state_ and _effect_. Read a row as "in _source_, when _trigger_ happens and _guard_ holds, the object moves to _target_ and performs _effect_".

- **From**: the source state. Write "any non-terminal state" when the transition applies to every state that is not final, instead of repeating rows.
- **Trigger**: the call of the application, the message of the server or the event that causes the transition, with its actor: "The application calls `connect()`.", "The server sends `interaction_ready`.", "The connection drops."
- **Guard**: an extra condition, or an empty cell.
- **To**: the target state.
- **Effect**: the promises the object settles and the events it emits, or an empty cell.

Before the table, the writer must list the states with one sentence each, and must name the initial state and the terminal states. If the object can leave every state, as a conversation leaves the `ended` state with `start()` or `resume()`, the writer must state that the object has no terminal state. After the table, the writer must state that the object ignores, or rejects, every trigger the table does not list.

The table must cover every transition in the code. The writer must derive it from the code, and must not copy it from an earlier comment.

Each state machine has one table, on the type of its state, such as `InteractionSessionState` or `ConversationStatus`. A class or a hook that has that state links to the type, and does not repeat the table.

A sample:

```ts
/**
 * The lifecycle state of a session.
 *
 * - `idle` is the initial state. In this state, the session has not opened the connection.
 * - In the `connecting` state, the session has opened the connection, and waits for `interaction_ready`.
 * - In the `ready` state, the interaction is running.
 * - In the `ending` state, the application has called `stop()`, and the session waits for `interaction_ended`.
 * - `ended` is a terminal state. The session moves to it when the server ends the interaction.
 * - `error` is a terminal state. The session moves to it when the server sends an `error` message, or the connection fails.
 * - `cancelled` is a terminal state. The session moves to it when the application closes the session, or aborts its signal.
 *
 * | From | Trigger | Guard | To | Effect |
 * | --- | --- | --- | --- | --- |
 * | `idle` | The application calls `connect()`. | | `connecting` | |
 * | `connecting` | The server sends `interaction_ready`. | | `ready` | The session resolves the promise of `connect()`. |
 * | `connecting` | The server sends `interaction_ended`. | | `ended` | The session rejects the promise of `connect()` with a `ConnectionError`. |
 * | `ready` | The application calls `stop()`. | | `ending` | The session sends `stop`. |
 * | `ready`, `ending` | The server sends `interaction_ended`. | | `ended` | The session resolves the promise of `stop()`. |
 * | any non-terminal state | The server sends `error`, or the connection fails. | | `error` | The session rejects the pending promises of `connect()` and `stop()`, and emits `error`. |
 * | any non-terminal state | The application calls `close()`, or aborts the signal. | | `cancelled` | The session rejects the pending promises of `connect()` and `stop()`. |
 *
 * The session emits `state_change` on every transition. After the session
 * moves to a terminal state, it ignores every later trigger.
 */
```

A Markdown table renders in the generated reference, in editor hovers and in the source, and needs no plugin. The writer must not use Mermaid: neither TypeDoc nor the docs site renders it.

## Use the terms of the product documentation

The comments must use the same terms as the docs site and the API specifications.

- Write "Stop Omnio's speech", not "cut Omnio off" or "barge in".
- Write "the connection", not "the WebSocket connection", where the text holds for any transport. Keep "WebSocket" only for the WebSocket transport itself.
- Write "message", never "frame".
- Write "tool handler" for the function that the application registers, and "tool" for the declaration in the create payload.
- The writer must not describe the conversation in turns. Omnio is full duplex: write "one continuous stretch of user input", not "the user's turn". Private names such as `turnChain` are no excuse to use the word in a comment.

## Be exact

- State limits, defaults and timeouts with their values and units: "at most 5 seconds", "@defaultValue 20000".
- Use `@defaultValue`, the TSDoc tag, not `@default`.
- Avoid "once" in the sense of "a single time" next to "once" in the sense of "after": write "exactly once" or "after".
- Avoid "just", "simply", "fine", "basically" and other conversational words.
- Do not use contractions.

## Link instead of repeating

- Link SDK symbols with `{@link Symbol}` on their first mention in a comment. TypeDoc validates these links.
- Link only to symbols that the reference of the same package documents. Write a symbol of another package, such as `BrowserConversation` in the React package, as code (`` `BrowserConversation` ``): TypeDoc cannot link it, and warns.
- Do not restate the wire semantics of a message or field that the API reference documents. State what the SDK does with the message, and link to the reference for the rest.

### Links to the docs site

A public comment links to the docs site on the first mention of a server message, a client message or a field of the create payload:

- Inline, with the TSDoc form `{@link URL | text}`: `{@link https://docs.soniox.com/api-reference/interactions/websocket-api#interaction_ready | interaction_ready}`. Write the text as the code name, without backticks: the link already marks it.
- For further reading about the whole member, with a `@see` tag after the other block tags: `@see {@link https://docs.soniox.com/omnio/tools | Tools}`.

The URLs must be absolute and start with `https://docs.soniox.com/`. A relative URL does not work in editor hovers or in the package on npm.

The URLs must point to stable anchors: the anchors of WebSocket messages are the message types, and the anchors of REST fields are the field paths (`create_interaction#recognition_context.terms`). Link a guide page only by its path, without an anchor to one of its headings, because headings change.

Private comments do not link to the docs site.

TypeDoc does not check URLs. After adding or changing a link, the writer must check that the page and the anchor exist in the docs repository: the message types in `public/interactions.asyncapi.yaml`, the fields in `public/openapi.yaml`, and the pages under `content/`.

## Do not leak internal details

Public comments must not mention private members, internal names, the internal behavior of the service, or the history of the code ("no longer", "used to", "was renamed"). Private comments can mention private members, but not the history of the code: git records it.

## Check the result

After editing doc comments, run:

```bash
npm run typecheck && npm run lint && npx prettier --check "packages/*/src/**/*.ts"
npx typedoc --options typedoc.node.json && npx typedoc --options typedoc.client.json && npx typedoc --options typedoc.react.json
```

The edit must not add TypeDoc warnings. Prettier does not wrap comments: the writer must wrap them by hand to the line width of the file. A Markdown table row cannot wrap, and can exceed the line width.
