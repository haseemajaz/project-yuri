import type { VoiceProvider } from './provider';

type ProviderFactory = () => VoiceProvider;

export class ProviderRegistry {
  private providers = new Map<string, ProviderFactory>();

  register(name: string, factory: ProviderFactory): void {
    this.providers.set(name.toLowerCase(), factory);
  }

  get(name: string): VoiceProvider {
    const factory = this.providers.get(name.toLowerCase());
    if (!factory) {
      throw new Error(`Provider not found: ${name}`);
    }
    return factory();
  }

  list(): string[] {
    return Array.from(this.providers.keys());
  }

  has(name: string): boolean {
    return this.providers.has(name.toLowerCase());
  }
}

export const providerRegistry = new ProviderRegistry();