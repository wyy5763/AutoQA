import type { TestEvent } from "./types.js";

export type TestEventListener = (event: TestEvent) => void;

/** Collects normalized browser/test events and fans them out to listeners. */
export class EventBus {
  private readonly events: TestEvent[] = [];
  private readonly listeners = new Set<TestEventListener>();

  subscribe(listener: TestEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(event: TestEvent): void {
    this.events.push(event);
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(event);
      } catch {
        // A listener failure must never break test execution.
      }
    }
  }

  list(): TestEvent[] {
    return [...this.events];
  }
}
