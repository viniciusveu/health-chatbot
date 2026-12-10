import { AnthropicTextGenerator } from './anthropic.text-generator';

function client(response: unknown) {
  const create = jest.fn().mockResolvedValue(response);
  return { create, client: { beta: { messages: { create } } } as never };
}

function message(overrides: Record<string, unknown> = {}) {
  return {
    stop_reason: 'end_turn',
    content: [
      { type: 'thinking', thinking: '', signature: 's' },
      { type: 'text', text: ' Olá, Ana! ' },
    ],
    ...overrides,
  };
}

describe('AnthropicTextGenerator', () => {
  it('sends the prompt to Claude Opus 5.5 with refusal fallbacks and returns the text', async () => {
    const { create, client: fake } = client(message());

    const text = await new AnthropicTextGenerator({
      apiKey: 'k',
      client: fake,
    }).generateContent('Escreva uma mensagem');

    expect(text).toBe('Olá, Ana!');
    expect(create).toHaveBeenCalledWith({
      model: 'claude-opus-5-5',
      max_tokens: 16_000,
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content: 'Escreva uma mensagem' }],
    });
  });

  it('uses the configured model and effort', async () => {
    const { create, client: fake } = client(message());

    await new AnthropicTextGenerator({
      apiKey: 'k',
      model: 'claude-sonnet-5-5',
      effort: 'low',
      client: fake,
    }).generateContent('p');

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'claude-sonnet-5-5',
        output_config: { effort: 'low' },
      }),
    );
  });

  it('refuses a text cut off by max_tokens', async () => {
    const { client: fake } = client(message({ stop_reason: 'max_tokens' }));

    await expect(
      new AnthropicTextGenerator({ apiKey: 'k', client: fake }).generateContent(
        'p',
      ),
    ).rejects.toThrow('stopped early (max_tokens)');
  });

  it('fails when the whole fallback chain declined', async () => {
    const { client: fake } = client(
      message({ stop_reason: 'refusal', content: [] }),
    );

    await expect(
      new AnthropicTextGenerator({ apiKey: 'k', client: fake }).generateContent(
        'p',
      ),
    ).rejects.toThrow('declined to write the message');
  });

  it('fails when there is no text block', async () => {
    const { client: fake } = client(
      message({ content: [{ type: 'thinking', thinking: '' }] }),
    );

    await expect(
      new AnthropicTextGenerator({ apiKey: 'k', client: fake }).generateContent(
        'p',
      ),
    ).rejects.toThrow('returned no text (end_turn)');
  });
});
