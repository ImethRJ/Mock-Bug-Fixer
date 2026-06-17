import { EventEmitter } from 'events';

class SystemEventBus extends EventEmitter {
  publish(event: string, payload: any) {
    this.emit(event, payload);
  }

  subscribe(event: string, callback: (payload: any) => void) {
    this.on(event, callback);
  }
}

export const eventBus = new SystemEventBus();
