// Buffered telemetry client: queues events and POSTs them to the collector in batches.

export const uuid = () =>
  globalThis.crypto?.randomUUID
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
        const r = (Math.random() * 16) | 0;
        return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

const MAX_QUEUE = 20000;
const MAX_BATCH = 500;

export class TelemetryClient {
  constructor({ endpoint, vehicleId, flushMs = 1000 }) {
    this.endpoint = endpoint;
    this.vehicleId = vehicleId;
    this.queue = [];
    this.seq = 0;
    this.sent = 0;
    this.connected = false;
    this.lastError = endpoint ? null : 'no collector';
    this.inflight = false;
    this.listeners = [];
    if (endpoint) setInterval(() => this.flush(), flushMs);
  }

  onEvent(fn) {
    this.listeners.push(fn);
  }

  emit(type, data, tripId = null) {
    const ev = {
      event_id: uuid(),
      event_type: type,
      vehicle_id: this.vehicleId,
      trip_id: tripId,
      seq: ++this.seq,
      timestamp: new Date().toISOString(),
      data,
    };
    this.queue.push(ev);
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
    for (const fn of this.listeners) fn(ev);
    return ev;
  }

  async flush() {
    if (!this.endpoint || this.inflight || !this.queue.length) return;
    const batch = this.queue.slice(0, MAX_BATCH);
    this.inflight = true;
    try {
      const res = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(batch),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Drop exactly what was sent; events emitted meanwhile stay queued.
      const idx = this.queue.indexOf(batch[batch.length - 1]);
      if (idx !== -1) this.queue.splice(0, idx + 1);
      this.sent += batch.length;
      this.connected = true;
      this.lastError = null;
    } catch (err) {
      this.connected = false;
      this.lastError = err.message;
    } finally {
      this.inflight = false;
    }
  }

  // Best-effort delivery when the tab closes. The server de-duplicates by event_id.
  beacon() {
    if (!this.endpoint || !this.queue.length) return;
    const body = new Blob([JSON.stringify(this.queue)], { type: 'application/json' });
    if (navigator.sendBeacon(this.endpoint, body)) this.queue = [];
  }
}
