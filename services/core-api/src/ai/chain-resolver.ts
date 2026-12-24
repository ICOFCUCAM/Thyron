import type { PoolClient } from 'pg';
import { NO_PERMITTED_PROVIDER, ProviderChain, type LlmProvider, type MediaCapability } from './gateway';

/** One provider, model and region the deployment offers (global.ai_provider_offer, migration 0051). Never a key. */
export interface OfferEntry {
  provider: string;
  model: string;
  region: string;
  /** The provider's place in the deployment's own chain (1: the primary). */
  position: number;
  /** The deployment's own model for this provider (AI_MODEL / AI_<PROVIDER>_MODEL). */
  is_default: boolean;
  /** Whether the provider's key is present in the deployment's secrets: presence only. */
  key_configured: boolean;
  streaming: boolean;
  media_capabilities: MediaCapability[];
}

export interface ChainEntry { provider: string; model: string; region: string }

/** The chain for one task: which configuration version chose it (null: the deployment's own chain). */
export interface ResolvedChain { chain: ProviderChain | null; configVersion: number | null; problem: string | null }

const key = (e: ChainEntry) => `${e.provider}\u0000${e.model}\u0000${e.region}`;

/**
 * The AI provider chain as the staff console configures it (M21, spec 03 §6.3). The deployment's
 * settings are the starting point and the upper bound: the worker registers what it offers
 * (global.register_ai_provider_offer) and the database accepts a configuration only within that
 * offer, approved by a second super administrator (migration 0051). The worker reads the
 * configuration in force (ai.active_provider_config) when each task starts, so an approved change
 * takes effect at the next task, without a restart. An entry the deployment no longer offers (it was
 * redeployed after the approval) is left out; with none left the task fails closed.
 *
 * Providers are built on first use, one per provider, model and region, and kept; keys are handed to
 * each provider by the factory from the process environment and never enter the database or a log.
 */
export class AiChainResolver {
  private readonly built = new Map<string, LlmProvider>();
  private readonly defaults: ChainEntry[];

  constructor(readonly offer: readonly OfferEntry[], private readonly build: (e: ChainEntry) => LlmProvider, seed: readonly LlmProvider[] = []) {
    for (const p of seed) this.built.set(key({ provider: p.name, model: p.model, region: p.region }), p);
    this.defaults = offer.filter((o) => o.is_default).sort((a, b) => a.position - b.position).map(({ provider, model, region }) => ({ provider, model, region }));
    if (this.defaults.length === 0) throw new Error('the AI provider offer has no default chain');
  }

  /** A fixed chain (tests, and deployments built with an explicit provider): its providers are the whole offer. */
  static fromChain(chain: ProviderChain): AiChainResolver {
    const offer = chain.providers.map((p, i): OfferEntry => ({ provider: p.name, model: p.model, region: p.region, position: i + 1, is_default: true,
      key_configured: true, streaming: p.streaming ?? false, media_capabilities: [...(p.mediaCapabilities ?? [])] }));
    return new AiChainResolver(offer, () => { throw new Error('a fixed chain builds no other provider'); }, chain.providers);
  }

  /** The deployment's own chain. */
  get deploymentChain(): ProviderChain { return this.chainOf(this.defaults)!; }

  /** Writes the offer for the staff console and the database's checks (worker login). */
  async register(c: PoolClient): Promise<void> {
    await c.query('SELECT global.register_ai_provider_offer($1)', [JSON.stringify(this.offer)]);
  }

  /** The chain for a task starting now, from the configuration in force. */
  async resolve(c: PoolClient): Promise<ResolvedChain> {
    const cfg = (await c.query('SELECT version, mode, entries FROM ai.active_provider_config()')).rows[0] as
      { version: number; mode: 'custom' | 'deployment'; entries: ChainEntry[] } | undefined;
    if (!cfg || cfg.mode === 'deployment') return { chain: this.deploymentChain, configVersion: cfg?.version ?? null, problem: null };
    const offered = cfg.entries.filter((e) => this.offer.some((o) => o.provider === e.provider && o.model === e.model && o.region === e.region && o.key_configured));
    const chain = this.chainOf(offered);
    return chain ? { chain, configVersion: cfg.version, problem: null }
      : { chain: null, configVersion: cfg.version, problem: `${NO_PERMITTED_PROVIDER}: the AI provider configuration in force names no provider this deployment offers` };
  }

  private chainOf(entries: readonly ChainEntry[]): ProviderChain | null {
    if (entries.length === 0) return null;
    return new ProviderChain(entries.map((e) => {
      const k = key(e);
      let p = this.built.get(k);
      if (!p) { p = this.build(e); this.built.set(k, p); }
      return p;
    }));
  }

  close() { for (const p of this.built.values()) p.close?.(); }
}
