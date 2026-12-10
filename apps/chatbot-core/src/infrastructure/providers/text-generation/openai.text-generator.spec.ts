import { OpenAITextGenerator } from './openai.text-generator';

function client(response: unknown) {
  const create = jest.fn().mockResolvedValue(response);
  return { create, client: { responses: { create } } as never };
}

function response(overrides: Record<string, unknown> = {}) {
  return {
    status: 'completed',
    incomplete_details: null,
    output: [
      {
        type: 'message',
        content: [{ type: 'output_text', text: ' Olá, Ana! ' }],
      },
    ],
    output_text: ' Olá, Ana! ',
    ...overrides,
  };
}

describe('OpenAITextGenerator', () => {
  it('calls the Responses API with the default model and returns the text', async () => {
    const { create, client: fake } = client(response());

    const text = await new OpenAITextGenerator({
      apiKey: 'k',
      client: fake,
    }).generateContent('Escreva uma mensagem');

    expect(text).toBe('Olá, Ana!');
    expect(create).toHaveBeenCalledWith({
      model: 'gpt-6-luna',
      input: 'Escreva uma mensagem',
      store: false,
    });
  });

  it('sends the reasoning effort only when configured', async () => {
    const { create, client: fake } = client(response());

    await new OpenAITextGenerator({
      apiKey: 'k',
      model: 'gpt-6.2-astra',
      reasoningEffort: 'low',
      client: fake,
    }).generateContent('p');

    expect(create).toHaveBeenCalledWith({
      model: 'gpt-6.2-astra',
      input: 'p',
      store: false,
      reasoning: { effort: 'low' },
    });
  });

  it('refuses an incomplete answer', async () => {
    const { client: fake } = client(
      response({
        status: 'incomplete',
        incomplete_details: { reason: 'max_output_tokens' },
      }),
    );

    await expect(
      new OpenAITextGenerator({ apiKey: 'k', client: fake }).generateContent(
        'p',
      ),
    ).rejects.toThrow('stopped early (max_output_tokens)');
  });

  it('fails on a refusal', async () => {
    const { client: fake } = client(
      response({
        output: [
          {
            type: 'message',
            content: [{ type: 'refusal', refusal: 'I cannot help' }],
          },
        ],
        output_text: '',
      }),
    );

    await expect(
      new OpenAITextGenerator({ apiKey: 'k', client: fake }).generateContent(
        'p',
      ),
    ).rejects.toThrow('declined to write the message');
  });
});
