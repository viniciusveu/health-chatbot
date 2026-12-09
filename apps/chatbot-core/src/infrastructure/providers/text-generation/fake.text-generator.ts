import { TextGenerator } from '../../../application/ports/text-generator.port';

/**
 * Deterministic adapter for tests and local runs without an API key. It
 * makes no network call and costs nothing.
 */
export class FakeTextGenerator extends TextGenerator {
  readonly prompts: string[] = [];

  generateContent(prompt: string): Promise<string> {
    this.prompts.push(prompt);
    const firstLine = prompt.trim().split('\n')[0].slice(0, 120);
    return Promise.resolve(`[mensagem de teste] ${firstLine}`);
  }
}
