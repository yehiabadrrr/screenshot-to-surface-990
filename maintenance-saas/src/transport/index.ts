// Where outgoing messages go. Stage 1 has only the simulator: nothing leaves the server. The WhatsApp Cloud
// API transport arrives in stage 3, behind both the global LIVE_SENDING switch and the company's own switch.
import { randomUUID } from 'node:crypto';
import { liveSendingAllowed } from '../lib/config';

export interface OutgoingMessage {
  companyId: string;
  to: string;
  text: string;
}
export interface Transport {
  name: string;
  send(message: OutgoingMessage): Promise<{ providerId: string }>;
}

/** The provider certainly did not receive the message. Any other error means it might have. */
export class NotSentError extends Error {
  override name = 'NotSentError';
  constructor(readonly code: string) {
    super(code);
  }
}

export const simulator: Transport = {
  name: 'simulator',
  send: async () => ({ providerId: `sim.${randomUUID()}` }),
};

export function transportFor(company: { liveSending: boolean }): Transport {
  if (company.liveSending && liveSendingAllowed()) throw new NotSentError('live_not_built');
  return simulator;
}
