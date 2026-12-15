/**
 * A value with change listeners, for React's `useSyncExternalStore`.
 *
 * The `subscribe` and `getSnapshot` methods are bound. The `set` method notifies the listeners only when
 * the new value differs from the current one by `Object.is`.
 *
 * @internal
 */
export class SnapshotStore<T> {
  private value: T;
  private readonly listeners = new Set<() => void>();

  constructor(initial: T) {
    this.value = initial;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): T => this.value;

  set(value: T): void {
    if (Object.is(value, this.value)) return;
    this.value = value;
    for (const listener of [...this.listeners]) listener();
  }
}
