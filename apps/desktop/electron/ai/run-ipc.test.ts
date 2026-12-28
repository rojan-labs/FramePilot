import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DurableRunEventMessage } from '../ipc/contract.js';
import { RunCoordinator, RunGateway } from './run-coordinator.js';
import { RunIpcHub, type RunIpcSender } from './run-ipc.js';
import { RunStore, type RunStoreIO } from './run-store.js';

class MemoryRunStoreIO implements RunStoreIO {
  private readonly wal = new Map<string, string>();
  private readonly snapshots = new Map<string, string>();

  public readSnapshot(runId: string): Promise<string | null> {
    return Promise.resolve(this.snapshots.get(runId) ?? null);
  }

  public readWal(runId: string): Promise<string | null> {
    return Promise.resolve(this.wal.get(runId) ?? null);
  }

  public appendWal(runId: string, record: string): Promise<void> {
    this.wal.set(runId, (this.wal.get(runId) ?? '') + record);
    return Promise.resolve();
  }

  public writeSnapshot(runId: string, record: string): Promise<void> {
    this.snapshots.set(runId, record);
    return Promise.resolve();
  }

  public quarantineRun(): Promise<string | null> {
    return Promise.resolve(null);
  }

  public listRunIds(): Promise<readonly string[]> {
    return Promise.resolve([...this.wal.keys()]);
  }
}

class RacingSender implements RunIpcSender {
  public readonly id = 7;
  public sendAttempts = 0;
  public failSend = false;
  private destroyedListener: (() => void) | undefined;

  public isDestroyed(): boolean {
    return false;
  }

  public send(_channel: string, _message: DurableRunEventMessage): void {
    this.sendAttempts += 1;
    if (this.failSend) throw new Error('Render frame was disposed');
  }

  public once(_event: 'destroyed', listener: () => void): void {
    this.destroyedListener = listener;
  }

  public removeListener(_event: 'destroyed', listener: () => void): void {
    if (this.destroyedListener === listener) this.destroyedListener = undefined;
  }
}

describe('RunIpcHub', () => {
  it('bounds oversized tool details replayed from a legacy WAL', async () => {
    const coordinator = new RunCoordinator(new RunStore(new MemoryRunStoreIO()));
    const hub = new RunIpcHub(new RunGateway(coordinator), 'run-event');
    const sender = new RacingSender();
    try {
      const started = await hub.start(sender, {
        projectId: 'project',
        projectRevision: 0,
        userPrompt: 'edit this',
        mode: 'agent',
      });
      await coordinator.recordStreamEvent({
        runId: started.snapshot.runId,
        projectId: 'project',
        event: {
          id: 'large-result',
          conversationId: 'conversation',
          turnId: 'turn',
          ts: 1,
          type: 'tool_result',
          toolCallId: 'read-project',
          summary: 'Reading the project',
          result: { history: [{ inverse: 'x'.repeat(300_000) }] },
        },
      });

      const replay = await hub.subscribe(sender, {
        runId: started.snapshot.runId,
        projectId: 'project',
        afterSequence: started.snapshot.lastSequence,
      });

      expect(JSON.stringify(replay.events)).not.toContain('x'.repeat(1_000));
      expect(replay.events[0]?.payload).toMatchObject({
        event: {
          summary: 'Reading the project',
          result: { omitted: true },
        },
      });
    } finally {
      hub.close();
    }
  });

  it('detaches a subscription when the renderer is disposed during send', async () => {
    const coordinator = new RunCoordinator(new RunStore(new MemoryRunStoreIO()));
    const hub = new RunIpcHub(new RunGateway(coordinator), 'run-event');
    const sender = new RacingSender();
    try {
      const started = await hub.start(sender, {
        projectId: 'project',
        projectRevision: 0,
        userPrompt: 'edit this',
        mode: 'agent',
      });
      await hub.subscribe(sender, {
        runId: started.snapshot.runId,
        projectId: 'project',
        afterSequence: started.snapshot.lastSequence,
      });

      sender.failSend = true;
      await coordinator.recordStreamEvent({
        runId: started.snapshot.runId,
        projectId: 'project',
        event: {
          id: 'event-1',
          conversationId: 'conversation',
          turnId: 'turn',
          ts: 1,
          type: 'notification',
          text: 'first',
        },
      });
      await coordinator.recordStreamEvent({
        runId: started.snapshot.runId,
        projectId: 'project',
        event: {
          id: 'event-2',
          conversationId: 'conversation',
          turnId: 'turn',
          ts: 2,
          type: 'notification',
          text: 'second',
        },
      });

      expect(sender.sendAttempts).toBe(1);
    } finally {
      hub.close();
    }
  });
});

class RecordingSender implements RunIpcSender {
  public readonly id = 8;
  public readonly messages: DurableRunEventMessage[] = [];
  public destroyed = false;
  public onMessage: ((message: DurableRunEventMessage) => void) | undefined;

  public isDestroyed(): boolean {
    return this.destroyed;
  }

  public send(_channel: string, message: DurableRunEventMessage): void {
    this.messages.push(message);
    this.onMessage?.(message);
  }

  public once(): void {}

  public removeListener(): void {}
}

describe('RunIpcHub subscription lifetime', () => {
  const projectId = 'project';
  const LONG_QUIET_MS = 4 * 60_000;
  const PAST_ACK_LEASE_MS = 80_000;
  let coordinator: RunCoordinator;
  let hub: RunIpcHub;
  let sender: RecordingSender;
  let runId: string;
  let cursor: number;
  let liveSubscribers: number;

  beforeEach(async () => {
    vi.useFakeTimers();
    coordinator = new RunCoordinator(new RunStore(new MemoryRunStoreIO()));
    liveSubscribers = 0;
    const subscribe = coordinator.subscribe.bind(coordinator);
    vi.spyOn(coordinator, 'subscribe').mockImplementation(async (...args) => {
      const subscription = await subscribe(...args);
      liveSubscribers += 1;
      return {
        ...subscription,
        unsubscribe: () => {
          liveSubscribers -= 1;
          subscription.unsubscribe();
        },
      };
    });
    hub = new RunIpcHub(new RunGateway(coordinator), 'run-event');
    sender = new RecordingSender();
    const started = await hub.start(sender, {
      projectId,
      projectRevision: 0,
      userPrompt: 'remove the background',
      mode: 'agent',
    });
    runId = started.snapshot.runId;
    cursor = started.snapshot.lastSequence;
  });

  afterEach(() => {
    hub.close();
    vi.useRealTimers();
  });

  const subscribeAt = (afterSequence: number) =>
    hub.subscribe(sender, { runId, projectId, afterSequence });

  const record = (text: string) =>
    coordinator.recordStreamEvent({
      runId,
      projectId,
      event: { id: text, conversationId: 'c', turnId: 't', ts: 1, type: 'notification', text },
    });

  const finish = () =>
    coordinator.complete({
      runId,
      projectId,
      status: 'completed',
      outcome: {
        kind: 'completed_no_changes',
        source: 'run_completed',
        changed: false,
        warnings: [],
        reason: 'Done.',
      },
    });

  const acknowledgeEverything = (): void => {
    sender.onMessage = ({ subscriptionId, event }) => {
      if (event !== undefined)
        hub.acknowledge(sender, { subscriptionId, sequence: event.sequence });
    };
  };

  it('keeps a live run subscribed through minutes without an event', async () => {
    acknowledgeEverything();
    await subscribeAt(cursor);
    vi.advanceTimersByTime(LONG_QUIET_MS);
    const first = await record('background removed');
    vi.advanceTimersByTime(LONG_QUIET_MS);
    const second = await record('clip placed');

    expect(sender.messages.map((message) => message.event?.sequence)).toEqual([
      first.sequence,
      second.sequence,
    ]);
    expect(liveSubscribers).toBe(1);
  });

  it('gives the renderer the full time to acknowledge an event that ends a quiet stretch', async () => {
    const { subscriptionId } = await subscribeAt(cursor);
    vi.advanceTimersByTime(LONG_QUIET_MS);
    const event = await record('late');
    vi.advanceTimersByTime(30_000);
    hub.acknowledge(sender, { subscriptionId, sequence: event.sequence });
    vi.advanceTimersByTime(LONG_QUIET_MS);

    expect(sender.messages).toHaveLength(1);
    expect(liveSubscribers).toBe(1);
  });

  it('releases a subscriber that stopped acknowledging and tells it to subscribe again', async () => {
    const { subscriptionId } = await subscribeAt(cursor);
    await record('unread');
    vi.advanceTimersByTime(PAST_ACK_LEASE_MS);

    expect(sender.messages.at(-1)).toEqual({
      subscriptionId,
      resyncRequired: { afterSequence: cursor },
    });
    expect(liveSubscribers).toBe(0);

    const resumed = await subscribeAt(cursor);
    expect(resumed.events).toHaveLength(1);
  });

  it('releases the subscription once the run ends, after sending the ending', async () => {
    acknowledgeEverything();
    await subscribeAt(cursor);
    await finish();

    expect(sender.messages.map((message) => message.event?.kind)).toEqual(['run.terminal']);
    expect(liveSubscribers).toBe(0);
  });

  it('keeps nothing for a run that had already ended', async () => {
    await finish();
    const replay = await subscribeAt(cursor);

    expect(replay.events.at(-1)?.kind).toBe('run.terminal');
    expect(liveSubscribers).toBe(0);
  });

  it('releases the subscription of a destroyed window even when the run is quiet', async () => {
    await subscribeAt(cursor);
    sender.destroyed = true;
    vi.advanceTimersByTime(PAST_ACK_LEASE_MS);

    expect(liveSubscribers).toBe(0);
    expect(sender.messages).toEqual([]);
  });
});
