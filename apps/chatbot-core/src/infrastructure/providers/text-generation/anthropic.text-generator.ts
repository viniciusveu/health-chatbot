import Anthropic from '@anthropic-ai/sdk';
import { TextGenerator } from '../../../application/ports/text-generator.port';

export const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-5-5';
export const ANTHROPIC_EFFORTS = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;
export type AnthropicEffort = (typeof ANTHROPIC_EFFORTS)[number];

const MAX_TOKENS = 16_000;
const REQUEST_TIMEOUT_MS = 60_000;

export interface AnthropicOptions {
  apiKey: string;
  model?: string;
  /** Thinking depth and token spend. Claude Opus 5.5 defaults to medium. */
  effort?: AnthropicEffort;
  /** Injectable for tests. */
  client?: Pick<Anthropic, 'beta'>;
}

/**
 * Claude adapter on the official SDK, which retries rate limits, 5xx,
 * overloaded (529) and timeouts with backoff (2 retries by default).
 */
export class AnthropicTextGenerator extends TextGenerator {
  private readonly client: Pick<Anthropic, 'beta'>;
  private readonly model: string;
  private readonly effort: AnthropicEffort;

  constructor(options: AnthropicOptions) {
    super();
    this.client =
      options.client ??
      new Anthropic({ apiKey: options.apiKey, timeout: REQUEST_TIMEOUT_MS });
    this.model = options.model || DEFAULT_ANTHROPIC_MODEL;
    this.effort = options.effort ?? 'medium';
  }

  async generateContent(prompt: string): Promise<string> {
    const label = `Anthropic ${this.model}`;
    const response = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: MAX_TOKENS,
      output_config: { effort: this.effort },
      // If a safety classifier declines, the API retries the same request on
      // a fallback model it picks, inside the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content: prompt }],
    });

    if (response.stop_reason === 'refusal') {
      throw new Error(`${label} declined to write the message`);
    }
    // A patient must not get half a message.
    if (response.stop_reason === 'max_tokens') {
      throw new Error(`${label} stopped early (max_tokens)`);
    }

    const text = response.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('')
      .trim();
    if (!text) {
      throw new Error(
        `${label} returned no text (${response.stop_reason ?? 'empty'})`,
      );
    }
    return text;
  }
}
