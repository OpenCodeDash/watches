import { EventEmitter } from "node:events";

export interface WatchEvent {
  type: string;
  [key: string]: unknown;
}

export class WatchEvents {
  private readonly emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(0);
  }

  emit(watchId: string, event: WatchEvent): void {
    this.emitter.emit(watchId, event);
  }

  on(watchId: string, listener: (event: WatchEvent) => void): () => void {
    this.emitter.on(watchId, listener);
    return () => this.emitter.off(watchId, listener);
  }
}
