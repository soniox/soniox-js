import type {
  ConversationLogEntry,
  ConversationLogOptions,
  ConversationLogStore,
} from '../../types/interaction-helpers.js';

const DEFAULT_LIMIT = 3000;

/**
 * The message log of a conversation.
 *
 * The class implements the public {@link ConversationLogStore}, and adds `add`, which the conversation
 * calls for every message. The `log` option `true` keeps 3000 entries. An object option keeps `limit`
 * entries, 3000 by default; a `limit` that is not a positive finite number turns the log off. When the
 * log is full, `add` drops the oldest entry. Unless the `audio` option is `true`, `add` drops `agent_output_audio`
 * messages.
 *
 * @internal
 */
export class MessageLog implements ConversationLogStore {
  /** The largest number of entries that the log keeps, or 0 when the log is off. */
  readonly limit: number;
  /** Whether the log keeps `agent_output_audio` messages. */
  readonly audio: boolean;
  private entries: ConversationLogEntry[] = [];
  private snapshot: readonly ConversationLogEntry[] = Object.freeze([]);
  private dirty = false;
  private readonly listeners = new Set<() => void>();

  constructor(option: boolean | ConversationLogOptions | undefined) {
    const limit = option === true ? DEFAULT_LIMIT : option ? (option.limit ?? DEFAULT_LIMIT) : 0;
    this.limit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
    this.audio = typeof option === 'object' && option !== null && option.audio === true;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /**
   * Returns the entries, oldest first, as a frozen array. The log returns a new array after every change,
   * and the same array while nothing changes.
   */
  readonly getSnapshot = (): readonly ConversationLogEntry[] => {
    if (this.dirty) {
      this.snapshot = Object.freeze([...this.entries]);
      this.dirty = false;
    }
    return this.snapshot;
  };

  add(entry: ConversationLogEntry): void {
    if (this.limit === 0) return;
    if (!this.audio && entry.message.type === 'agent_output_audio') return;
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit);
    this.changed();
  }

  /** Removes every entry. */
  clear(): void {
    if (this.entries.length === 0) return;
    this.entries = [];
    this.changed();
  }

  private changed(): void {
    this.dirty = true;
    for (const listener of [...this.listeners]) listener();
  }
}
