import type { RetryOptions } from '@app/shared/helpers';
import { TextGenerator } from '../../../application/ports/text-generator.port';
import { postLlmJson } from './llm-http';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta';
const REQUEST_TIMEOUT_MS = 20_000;

export interface GeminiOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  retry?: Partial<RetryOptions>;
}

interface GenerateContentResponse {
  candidates?: {
    finishReason?: string;
    content?: { parts?: { text?: string }[] };
  }[];
  promptFeedback?: { blockReason?: string };
}

/** Gemini adapter over the REST API (no SDK needed for one call). */
export class GeminiTextGenerator extends TextGenerator {
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  constructor(private readonly options: GeminiOptions) {
    super();
    this.model = options.model || DEFAULT_GEMINI_MODEL;
    this.baseUrl = options.baseUrl || GEMINI_API_URL;
    this.timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  async generateContent(prompt: string): Promise<string> {
    const label = `Gemini ${this.model}`;
    const json = await postLlmJson<GenerateContentResponse>({
      label,
      url: `${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`,
      // In a header, not the query string, so the key never shows up in
      // URLs, proxies or logged request objects.
      headers: { 'x-goog-api-key': this.options.apiKey },
      body: { contents: [{ parts: [{ text: prompt }] }] },
      timeoutMs: this.timeoutMs,
      retry: this.options.retry,
    });

    const candidate = json.candidates?.[0];
    const text = candidate?.content?.parts
      ?.map((part) => part.text ?? '')
      .join('')
      .trim();

    if (!text) {
      const reason =
        json.promptFeedback?.blockReason ?? candidate?.finishReason ?? 'empty';
      throw new Error(`${label} returned no text (${reason})`);
    }
    // MAX_TOKENS, SAFETY, RECITATION...: the text stops mid-sentence, and a
    // patient must not get half a message.
    if (candidate?.finishReason && candidate.finishReason !== 'STOP') {
      throw new Error(`${label} stopped early (${candidate.finishReason})`);
    }

    return text;
  }
}
