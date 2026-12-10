import { ConfigService } from '@nestjs/config';
import { createTextGenerator } from './text-generator.provider';
import { FakeTextGenerator } from './fake.text-generator';
import { GeminiTextGenerator } from './gemini.text-generator';
import { AnthropicTextGenerator } from './anthropic.text-generator';
import { OpenAITextGenerator } from './openai.text-generator';

function config(env: Record<string, string>): ConfigService {
  return {
    get: (key: string) => env[key],
    getOrThrow: (key: string) => {
      if (env[key] === undefined) throw new Error(`${key} is not defined`);
      return env[key];
    },
  } as unknown as ConfigService;
}

describe('createTextGenerator', () => {
  it('uses Gemini by default', () => {
    expect(createTextGenerator(config({ GOOGLE_API_KEY: 'k' }))).toBeInstanceOf(
      GeminiTextGenerator,
    );
  });

  it('uses the fake in tests', () => {
    expect(createTextGenerator(config({ NODE_ENV: 'test' }))).toBeInstanceOf(
      FakeTextGenerator,
    );
  });

  it('follows LLM_PROVIDER when it is set', () => {
    expect(
      createTextGenerator(
        config({
          NODE_ENV: 'test',
          LLM_PROVIDER: 'gemini',
          GOOGLE_API_KEY: 'k',
        }),
      ),
    ).toBeInstanceOf(GeminiTextGenerator);
    expect(
      createTextGenerator(config({ LLM_PROVIDER: 'fake' })),
    ).toBeInstanceOf(FakeTextGenerator);
  });

  it('fails at startup when Gemini has no API key', () => {
    expect(() => createTextGenerator(config({}))).toThrow(
      'GOOGLE_API_KEY is required for LLM_PROVIDER=gemini',
    );
  });

  it('fails at startup when the API key is empty, as in .env.example', () => {
    expect(() => createTextGenerator(config({ GOOGLE_API_KEY: ' ' }))).toThrow(
      'GOOGLE_API_KEY is required',
    );
  });

  it('accepts the provider name in any case and with spaces', () => {
    expect(
      createTextGenerator(config({ LLM_PROVIDER: ' Fake ' })),
    ).toBeInstanceOf(FakeTextGenerator);
  });

  it('fails at startup on an unknown provider', () => {
    expect(() => createTextGenerator(config({ LLM_PROVIDER: 'gpt' }))).toThrow(
      'Unknown LLM_PROVIDER "gpt". Use one of: gemini, anthropic, openai, fake',
    );
  });

  it('builds the Anthropic adapter with its own key', () => {
    expect(
      createTextGenerator(
        config({ LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k' }),
      ),
    ).toBeInstanceOf(AnthropicTextGenerator);
    expect(() =>
      createTextGenerator(
        config({ LLM_PROVIDER: 'anthropic', GOOGLE_API_KEY: 'k' }),
      ),
    ).toThrow('ANTHROPIC_API_KEY is required for LLM_PROVIDER=anthropic');
  });

  it('builds the OpenAI adapter with its own key', () => {
    expect(
      createTextGenerator(
        config({ LLM_PROVIDER: 'openai', OPENAI_API_KEY: 'k' }),
      ),
    ).toBeInstanceOf(OpenAITextGenerator);
    expect(() =>
      createTextGenerator(config({ LLM_PROVIDER: 'openai' })),
    ).toThrow('OPENAI_API_KEY is required for LLM_PROVIDER=openai');
  });

  it('fails at startup on an unknown effort level', () => {
    expect(() =>
      createTextGenerator(
        config({
          LLM_PROVIDER: 'anthropic',
          ANTHROPIC_API_KEY: 'k',
          ANTHROPIC_EFFORT: 'hihg',
        }),
      ),
    ).toThrow('Invalid ANTHROPIC_EFFORT "hihg"');
  });
});

describe('FakeTextGenerator', () => {
  it('answers deterministically without calling any API', async () => {
    const fake = new FakeTextGenerator();

    await expect(
      fake.generateContent('Generate a WhatsApp message\nwith details'),
    ).resolves.toBe('[mensagem de teste] Generate a WhatsApp message');
  });
});
