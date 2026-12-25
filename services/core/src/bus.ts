import { EventEmitter } from 'node:events';
import { Redis } from 'ioredis';

export type BusMessageHandler = (payload: string) => void;
export type JobHandler = (payload: string) => Promise<void>;

export interface MessageBus {
  kind: 'redis' | 'memory';
  publish(channel: string, payload: string): Promise<void>;
  subscribe(channel: string, handler: BusMessageHandler): Promise<() => void>;
  enqueueJob(queue: string, payload: string): Promise<void>;
  consumeJobs(queue: string, handler: JobHandler): Promise<() => void>;
  close(): Promise<void>;
}

/**
 * In-process EventEmitter bus & async FIFO queue.
 * Ideal for local single-process development and multi-instance unit tests
 * that share a single InMemoryMessageBus instance.
 */
export class InMemoryMessageBus implements MessageBus {
  kind: 'memory' = 'memory';
  private emitter = new EventEmitter();
  private queues = new Map<string, string[]>();
  private consumers = new Map<string, Set<JobHandler>>();
  private draining = new Set<string>();

  constructor() {
    this.emitter.setMaxListeners(1000);
  }

  async publish(channel: string, payload: string): Promise<void> {
    this.emitter.emit(channel, payload);
  }

  async subscribe(channel: string, handler: BusMessageHandler): Promise<() => void> {
    this.emitter.on(channel, handler);
    return () => {
      this.emitter.off(channel, handler);
    };
  }

  async enqueueJob(queue: string, payload: string): Promise<void> {
    const q = this.queues.get(queue) ?? [];
    q.push(payload);
    this.queues.set(queue, q);
    void this.drain(queue);
  }

  async consumeJobs(queue: string, handler: JobHandler): Promise<() => void> {
    const set = this.consumers.get(queue) ?? new Set<JobHandler>();
    set.add(handler);
    this.consumers.set(queue, set);
    void this.drain(queue);
    return () => {
      set.delete(handler);
    };
  }

  private async drain(queue: string): Promise<void> {
    if (this.draining.has(queue)) return;
    const handlers = this.consumers.get(queue);
    if (!handlers || handlers.size === 0) return;

    this.draining.add(queue);
    try {
      while (true) {
        const q = this.queues.get(queue);
        if (!q || q.length === 0) break;
        const item = q.shift()!;
        const handler = handlers.values().next().value;
        if (!handler) {
          q.unshift(item);
          break;
        }
        try {
          await handler(item);
        } catch (err) {
          console.error(`[InMemoryMessageBus] job handler error on ${queue}:`, err);
        }
      }
    } finally {
      this.draining.delete(queue);
    }
  }

  async close(): Promise<void> {
    this.emitter.removeAllListeners();
    this.queues.clear();
    this.consumers.clear();
  }
}

/**
 * Redis-backed pub/sub & job queue for multi-instance production deployments.
 */
export class RedisMessageBus implements MessageBus {
  kind: 'redis' = 'redis';
  private pub: Redis;
  private sub: Redis;
  private handlers = new Map<string, Set<BusMessageHandler>>();
  private stopFns: Array<() => void> = [];

  constructor(private redisUrl: string) {
    this.pub = new Redis(redisUrl, { maxRetriesPerRequest: 3, enableReadyCheck: true });
    this.sub = new Redis(redisUrl, { maxRetriesPerRequest: 3, enableReadyCheck: true });

    this.sub.on('message', (channel, message) => {
      const set = this.handlers.get(channel);
      if (!set) return;
      for (const h of set) {
        try {
          h(message);
        } catch (err) {
          console.error(`[RedisMessageBus] handler error on ${channel}:`, err);
        }
      }
    });
  }

  async publish(channel: string, payload: string): Promise<void> {
    await this.pub.publish(channel, payload);
  }

  async subscribe(channel: string, handler: BusMessageHandler): Promise<() => void> {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
      await this.sub.subscribe(channel);
    }
    set.add(handler);
    return () => {
      const current = this.handlers.get(channel);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.handlers.delete(channel);
        void this.sub.unsubscribe(channel);
      }
    };
  }

  async enqueueJob(queue: string, payload: string): Promise<void> {
    await this.pub.rpush(queue, payload);
  }

  async consumeJobs(queue: string, handler: JobHandler): Promise<() => void> {
    const workerClient = new Redis(this.redisUrl, { maxRetriesPerRequest: null });
    let active = true;
    const stop = () => {
      active = false;
      workerClient.disconnect();
    };
    this.stopFns.push(stop);

    const loop = async () => {
      while (active) {
        try {
          const item = await workerClient.blpop(queue, 2);
          if (item && item[1]) {
            await handler(item[1]);
          }
        } catch (err) {
          if (active) {
            console.error(`[RedisMessageBus] queue error on ${queue}:`, err);
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      }
    };
    void loop();
    return stop;
  }

  async close(): Promise<void> {
    for (const stop of this.stopFns) stop();
    this.stopFns = [];
    await Promise.allSettled([this.pub.quit(), this.sub.quit()]);
  }
}

export async function createMessageBus(redisUrl: string): Promise<MessageBus> {
  if (redisUrl && (redisUrl.startsWith('redis://') || redisUrl.startsWith('rediss://'))) {
    const bus = new RedisMessageBus(redisUrl);
    return bus;
  }
  return new InMemoryMessageBus();
}
