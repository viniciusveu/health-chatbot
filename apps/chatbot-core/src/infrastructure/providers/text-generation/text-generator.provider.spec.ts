import { ConfigService } from '@nestjs/config';
import { createTextGenerator } from './text-generator.provider';
import { FakeTextGenerator } from './fake.text-generator';
import { GeminiTextGenerator } from './gemini.text-generator';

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
    expect(() => createTextGenerator(config({}))).toThrow('GOOGLE_API_KEY');
  });

  it('fails at startup on an unknown provider', () => {
    expect(() => createTextGenerator(config({ LLM_PROVIDER: 'gpt' }))).toThrow(
      'Unknown LLM_PROVIDER "gpt". Use one of: gemini, fake',
    );
  });
});

describe('FakeTextGenerator', () => {
  it('answers deterministically without calling any API', async () => {
    const fake = new FakeTextGenerator();

    await expect(
      fake.generateContent('Generate a WhatsApp message\nwith details'),
    ).resolves.toBe('[mensagem de teste] Generate a WhatsApp message');
    expect(fake.prompts).toHaveLength(1);
  });
});
