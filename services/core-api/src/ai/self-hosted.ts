import { ChatCompletionsProvider, type SelfHostedOptions } from './chat-completions';

export type { SelfHostedOptions } from './chat-completions';

/**
 * The in-country AI provider (spec 10 §6.3 "AI without foreign providers",
 * §6.4 "a self-hosted model pack"; ADR-0029, ADR-0042): an inference server
 * that the customer runs inside its own country or premises, through the
 * chat-completions interface. The location label is its `region`; start-up
 * refuses a label outside the registered AI locations it is given.
 */
export class SelfHostedProvider extends ChatCompletionsProvider {
  constructor(model: string, region: string, opts: SelfHostedOptions) {
    super('self_hosted', 'the self-hosted model', model, region, opts);
  }
}
