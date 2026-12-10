import { GeminiTextGenerator } from './gemini.text-generator';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('GeminiTextGenerator', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => fetchMock.mockRestore());

  it('calls the configured model with the key in a header', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        candidates: [{ content: { parts: [{ text: ' Olá, Ana! ' }] } }],
      }),
    );

    const text = await new GeminiTextGenerator({
      apiKey: 'secret-key',
      model: 'gemini-3.6-flash',
    }).generateContent('Escreva uma mensagem');

    expect(text).toBe('Olá, Ana!');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent',
    );
    expect(url).not.toContain('secret-key');
    expect(init.headers['x-goog-api-key']).toBe('secret-key');
    expect(JSON.parse(init.body)).toEqual({
      contents: [{ parts: [{ text: 'Escreva uma mensagem' }] }],
    });
  });

  it('uses a supported default model', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        candidates: [{ content: { parts: [{ text: 'x' }] } }],
      }),
    );

    await new GeminiTextGenerator({ apiKey: 'k' }).generateContent('p');

    expect(fetchMock.mock.calls[0][0]).toContain(
      '/models/gemini-3.5-flash-lite:generateContent',
    );
  });

  it('throws on an API error instead of returning undefined', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(404, { error: { message: 'model not found' } }),
    );

    await expect(
      new GeminiTextGenerator({ apiKey: 'secret-key' }).generateContent('p'),
    ).rejects.toThrow(
      'Gemini gemini-3.5-flash-lite responded 404: model not found',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries a rate limit and then succeeds', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse(429, { error: { message: 'RESOURCE_EXHAUSTED' } }),
      )
      .mockResolvedValueOnce(
        jsonResponse(200, {
          candidates: [
            { finishReason: 'STOP', content: { parts: [{ text: 'Olá' }] } },
          ],
        }),
      );

    const text = await new GeminiTextGenerator({
      apiKey: 'k',
      retry: { sleep: () => Promise.resolve() },
    }).generateContent('p');

    expect(text).toBe('Olá');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up after the retries and keeps the error short', async () => {
    const htmlPage = `<html>${'x'.repeat(5_000)}</html>`;
    fetchMock.mockImplementation(() =>
      Promise.resolve(new Response(htmlPage, { status: 503 })),
    );

    const error = await new GeminiTextGenerator({
      apiKey: 'k',
      retry: { sleep: () => Promise.resolve() },
    })
      .generateContent('p')
      .catch((e: Error) => e);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect((error as Error).message).toMatch(/responded 503/);
    expect((error as Error).message.length).toBeLessThan(400);
  });

  it('retries a timeout', async () => {
    fetchMock
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'))
      .mockResolvedValueOnce(
        jsonResponse(200, {
          candidates: [{ content: { parts: [{ text: 'x' }] } }],
        }),
      );

    await expect(
      new GeminiTextGenerator({
        apiKey: 'k',
        retry: { sleep: () => Promise.resolve() },
      }).generateContent('p'),
    ).resolves.toBe('x');
  });

  it('refuses a text cut off by the token limit', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        candidates: [
          {
            finishReason: 'MAX_TOKENS',
            content: {
              parts: [{ text: 'Olá, sua consulta está marcada para' }],
            },
          },
        ],
      }),
    );

    await expect(
      new GeminiTextGenerator({ apiKey: 'k' }).generateContent('p'),
    ).rejects.toThrow('stopped early (MAX_TOKENS)');
  });

  it('throws when the response has no text, for example a blocked prompt', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { promptFeedback: { blockReason: 'SAFETY' } }),
    );

    await expect(
      new GeminiTextGenerator({ apiKey: 'k' }).generateContent('p'),
    ).rejects.toThrow('returned no text (SAFETY)');
  });
});
