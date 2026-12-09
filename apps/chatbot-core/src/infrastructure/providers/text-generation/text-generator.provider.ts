import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TextGenerator } from '../../../application/ports/text-generator.port';
import { FakeTextGenerator } from './fake.text-generator';
import { GeminiTextGenerator } from './gemini.text-generator';

export const LLM_PROVIDERS = ['gemini', 'fake'] as const;
export type LlmProvider = (typeof LLM_PROVIDERS)[number];

/**
 * Picks the adapter from LLM_PROVIDER. Without it, tests (NODE_ENV=test) use
 * the fake and everything else uses Gemini. An unknown value fails at
 * startup instead of at the first patient message.
 */
export function createTextGenerator(config: ConfigService): TextGenerator {
  const provider =
    config.get<string>('LLM_PROVIDER') ||
    (config.get<string>('NODE_ENV') === 'test' ? 'fake' : 'gemini');

  switch (provider) {
    case 'gemini':
      return new GeminiTextGenerator({
        apiKey: config.getOrThrow<string>('GOOGLE_API_KEY'),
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

export const textGeneratorProvider: Provider = {
  provide: TextGenerator,
  inject: [ConfigService],
  useFactory: createTextGenerator,
};
