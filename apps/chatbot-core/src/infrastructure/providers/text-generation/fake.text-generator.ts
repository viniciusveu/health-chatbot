import { TextGenerator } from '../../../application/ports/text-generator.port';

/**
 * Deterministic adapter for tests and local runs without an API key. It
 * makes no network call and costs nothing. It replaces only the LLM: unless
 * NODE_ENV=test, message-worker still sends the text through Twilio.
 */
export class FakeTextGenerator extends TextGenerator {
  generateContent(prompt: string): Promise<string> {
    const firstLine = prompt.trim().split('\n')[0].slice(0, 120);
    return Promise.resolve(`[mensagem de teste] ${firstLine}`);
  }
}
