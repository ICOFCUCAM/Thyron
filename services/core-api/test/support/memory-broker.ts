import type { BrokerAdapter } from '../../src/events/relay';

/**
 * A message broker in memory with JetStream's de-duplication semantics: a
 * message whose id was stored within the duplicate window is acknowledged
 * again but not stored twice. Failures can be injected: `failNext` refuses
 * the next publishes; `crashAfterStore` stores the next message and then
 * fails, as if the acknowledgement were lost on the way back.
 */
export class MemoryJetStream implements BrokerAdapter {
  readonly name = 'memory';
  readonly messages: { subject: string; id: string; envelope: Record<string, unknown>; seq: number }[] = [];
  private readonly seen = new Map<string, number>();
  publishes = 0;
  duplicates = 0;
  failNext = 0;
  crashAfterStore = 0;

  constructor(private readonly duplicateWindowMs = 2 * 3600 * 1000) {}

  async publish(subject: string, envelope: Record<string, unknown>, messageId: string): Promise<void> {
    this.publishes++;
    if (this.failNext > 0) { this.failNext--; throw new Error('broker unavailable'); }
    const at = this.seen.get(messageId);
    if (at !== undefined && Date.now() - at < this.duplicateWindowMs) {
      this.duplicates++;
    } else {
      this.seen.set(messageId, Date.now());
      this.messages.push({ subject, id: messageId, envelope, seq: this.messages.length + 1 });
    }
    if (this.crashAfterStore > 0) { this.crashAfterStore--; throw new Error('acknowledgement lost'); }
  }
}
