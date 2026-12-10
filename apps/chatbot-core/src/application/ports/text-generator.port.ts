/**
 * Port for the LLM that writes patient messages. Use cases depend on this
 * abstraction only; the adapter is chosen at startup with LLM_PROVIDER.
 *
 * An abstract class (not an interface) so it can be the Nest injection token.
 */
export abstract class TextGenerator {
  abstract generateContent(prompt: string): Promise<string>;
}
