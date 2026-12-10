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
/**
 * Generous on purpose: Opus 5.5 always thinks, and a refusal plus its
 * fallback attempt run inside the same call. Each timeout is retried by the
 * SDK and billed, so a short one costs more than it saves.
 */
const REQUEST_TIMEOUT_MS = 180_000;
/** Stop reasons of a complete answer; anything else means partial text. */
const COMPLETE_STOP_REASONS = new Set(['end_turn', 'stop_sequence']);

export interface AnthropicOptions {
  apiKey: string;
  model?: string;
  /**
   * Thinking depth and token spend. Left out, the model's own default applies
   * (medium on Claude Opus 5.5); some older models accept no effort at all.
   */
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
  private readonly effort?: AnthropicEffort;

  constructor(options: AnthropicOptions) {
    super();
    this.client =
      options.client ??
      new Anthropic({ apiKey: options.apiKey, timeout: REQUEST_TIMEOUT_MS });
    this.model = options.model || DEFAULT_ANTHROPIC_MODEL;
    this.effort = options.effort;
  }

  async generateContent(prompt: string): Promise<string> {
    const label = `Anthropic ${this.model}`;
    const response = await this.client.beta.messages.create({
      model: this.model,
      max_tokens: MAX_TOKENS,
      ...(this.effort && { output_config: { effort: this.effort } }),
      // If a safety classifier declines, the API retries the same request on
      // a fallback model it picks, inside the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content: prompt }],
    });

    if (response.stop_reason === 'refusal') {
      // The category tells false positives apart. recommended_model is set
      // when the fallback model was busy and never ran.
      const details = response.stop_details;
      throw new Error(
        `${label} declined to write the message (category: ${details?.category ?? 'none'}` +
          `${details?.recommended_model ? `, try ${details.recommended_model}` : ''})`,
      );
    }
    // max_tokens, pause_turn...: the text is partial, and a patient must not
    // get half a message.
    if (!COMPLETE_STOP_REASONS.has(response.stop_reason ?? '')) {
      throw new Error(`${label} stopped early (${response.stop_reason})`);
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
