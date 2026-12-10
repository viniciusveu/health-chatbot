import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TextGenerator } from '../../../application/ports/text-generator.port';
import {
  ANTHROPIC_EFFORTS,
  type AnthropicEffort,
  AnthropicTextGenerator,
} from './anthropic.text-generator';
import { FakeTextGenerator } from './fake.text-generator';
import { GeminiTextGenerator } from './gemini.text-generator';
import {
  OPENAI_REASONING_EFFORTS,
  type OpenAIReasoningEffort,
  OpenAITextGenerator,
} from './openai.text-generator';

export const LLM_PROVIDERS = ['gemini', 'anthropic', 'openai', 'fake'] as const;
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
    case 'anthropic':
      return new AnthropicTextGenerator({
        apiKey: requireSetting(config, 'ANTHROPIC_API_KEY', provider),
        model: config.get<string>('ANTHROPIC_MODEL'),
        effort: optionalChoice<AnthropicEffort>(
          config,
          'ANTHROPIC_EFFORT',
          ANTHROPIC_EFFORTS,
        ),
      });
    case 'openai':
      return new OpenAITextGenerator({
        apiKey: requireSetting(config, 'OPENAI_API_KEY', provider),
        model: config.get<string>('OPENAI_MODEL'),
        reasoningEffort: optionalChoice<OpenAIReasoningEffort>(
          config,
          'OPENAI_REASONING_EFFORT',
          OPENAI_REASONING_EFFORTS,
        ),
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

/** An optional setting limited to known values, so a typo fails at startup. */
function optionalChoice<T extends string>(
  config: ConfigService,
  key: string,
  choices: readonly T[],
): T | undefined {
  const value = config.get<string>(key)?.trim().toLowerCase();
  if (!value) return undefined;
  if (!choices.includes(value as T)) {
    throw new Error(
      `Invalid ${key} "${value}". Use one of: ${choices.join(', ')}`,
    );
  }
  return value as T;
}

export const textGeneratorProvider: Provider = {
  provide: TextGenerator,
  inject: [ConfigService],
  useFactory: createTextGenerator,
};
