import type { TransactionEvent } from "@vigilpay/shared";
import { setQueueDepth } from "../metrics/memory.js";

const events: TransactionEvent[] = [];
let head = 0;
let notifyConsumer: (() => void) | undefined;

function queueLength() {
  return events.length - head;
}

export function enqueueMemory(event: TransactionEvent) {
  events.push(event);
  setQueueDepth(queueLength());
  notifyConsumer?.();
}

async function nextEvent(): Promise<TransactionEvent> {
  while (queueLength() === 0) {
    await new Promise<void>((resolve) => { notifyConsumer = resolve; });
    notifyConsumer = undefined;
  }
  const event = events[head++];
  if (head > 256 && head * 2 > events.length) {
    events.splice(0, head);
    head = 0;
  }
  setQueueDepth(queueLength());
  return event!;
}

export async function consumeMemoryQueue(handle: (event: TransactionEvent) => Promise<void>) {
  for (;;) {
    const event = await nextEvent();
    await handle(event);
  }
}
