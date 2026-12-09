import { TextGenerator } from '../../../application/ports/text-generator.port';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta';
const REQUEST_TIMEOUT_MS = 20_000;

export interface GeminiOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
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
    const response = await fetch(
      `${this.baseUrl}/models/${encodeURIComponent(this.model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // In a header, not the query string, so the key never shows up in
          // URLs, proxies or logged request objects.
          'x-goog-api-key': this.options.apiKey,
        },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );

    if (!response.ok) {
      throw new Error(
        `Gemini ${this.model} responded ${response.status}: ${await response.text()}`,
      );
    }

    const json = (await response.json()) as GenerateContentResponse;
    const candidate = json.candidates?.[0];
    const text = candidate?.content?.parts
      ?.map((part) => part.text ?? '')
      .join('')
      .trim();

    if (!text) {
      const reason =
        json.promptFeedback?.blockReason ?? candidate?.finishReason ?? 'empty';
      throw new Error(`Gemini ${this.model} returned no text (${reason})`);
    }

    return text;
  }
}
