import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TextGenerator } from '../../../application/ports/text-generator.port';
import { FakeTextGenerator } from './fake.text-generator';
import { GeminiTextGenerator } from './gemini.text-generator';

export const LLM_PROVIDERS = ['gemini', 'fake'] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

/**
 * Picks the adapter from LLM_PROVIDER. Without it, tests (NODE_ENV=test) use
 * the fake and everything else uses Gemini. An unknown value or a missing
 * API key fails at startup instead of at the first patient message.
 */
export function createTextGenerator(config: ConfigService): TextGenerator {
  const provider = (
    config.get<string>('LLM_PROVIDER')?.trim() ||
    (config.get<string>('NODE_ENV') === 'test' ? 'fake' : 'gemini')
  ).toLowerCase();

  switch (provider) {
    case 'gemini':
      return new GeminiTextGenerator({
        apiKey: requireSetting(config, 'GOOGLE_API_KEY', provider),
        model: config.get<string>('GEMINI_MODEL'),
      });
    case 'fake':
      return new FakeTextGenerator();
    default:
      throw new Error(
        `Unknown LLM_PROVIDER "${provider}". Use one of: ${LLM_PROVIDERS.join(', ')}`,
      );
  }
}

/** Like getOrThrow, but an empty value (`KEY=` in .env) also fails. */
function requireSetting(
  config: ConfigService,
  key: string,
  provider: string,
): string {
  const value = config.get<string>(key)?.trim();
  if (!value) {
    throw new Error(`${key} is required for LLM_PROVIDER=${provider}`);
  }
  return value;
}

export const textGeneratorProvider: Provider = {
  provide: TextGenerator,
  inject: [ConfigService],
  useFactory: createTextGenerator,
};
