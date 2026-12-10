import OpenAI from 'openai';
import { ReasoningEffort } from 'openai/resources/shared';
import { TextGenerator } from '../../../application/ports/text-generator.port';

export const DEFAULT_OPENAI_MODEL = 'gpt-6-luna';
export const OPENAI_REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;
export type OpenAIReasoningEffort = (typeof OPENAI_REASONING_EFFORTS)[number];

/** Generous on purpose: each timeout is retried by the SDK and billed. */
const REQUEST_TIMEOUT_MS = 180_000;

export interface OpenAIOptions {
  apiKey: string;
  model?: string;
  /** Left out, the model's own default applies. */
  reasoningEffort?: OpenAIReasoningEffort;
  /** Injectable for tests. */
  client?: Pick<OpenAI, 'responses'>;
}

/**
 * OpenAI adapter on the official SDK and the Responses API. The SDK retries
 * rate limits, 5xx and timeouts with backoff (2 retries by default).
 */
export class OpenAITextGenerator extends TextGenerator {
  private readonly client: Pick<OpenAI, 'responses'>;
  private readonly model: string;
  private readonly reasoningEffort?: ReasoningEffort;

  constructor(options: OpenAIOptions) {
    super();
    this.client =
      options.client ??
      new OpenAI({ apiKey: options.apiKey, timeout: REQUEST_TIMEOUT_MS });
    this.model = options.model || DEFAULT_OPENAI_MODEL;
    this.reasoningEffort = options.reasoningEffort;
  }

  async generateContent(prompt: string): Promise<string> {
    const label = `OpenAI ${this.model}`;
    const response = await this.client.responses.create({
      model: this.model,
      input: prompt,
      // Responses are stored for 30 days by default. The prompt holds the
      // patient's name, age and appointment, and nothing here reads it back.
      store: false,
      ...(this.reasoningEffort && {
        reasoning: { effort: this.reasoningEffort },
      }),
    });

    // max_output_tokens or content_filter: the text stops mid-sentence.
    if (response.status === 'incomplete') {
      throw new Error(
        `${label} stopped early (${response.incomplete_details?.reason ?? 'incomplete'})`,
      );
    }

    const refusal = response.output
      .flatMap((item) => (item.type === 'message' ? item.content : []))
      .find((part) => part.type === 'refusal');
    if (refusal) {
      throw new Error(`${label} declined to write the message`);
    }

    const text = response.output_text?.trim();
    if (!text) {
      throw new Error(`${label} returned no text (${response.status})`);
    }
    return text;
  }
}
