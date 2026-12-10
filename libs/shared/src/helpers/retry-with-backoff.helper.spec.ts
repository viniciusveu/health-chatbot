import {
  computeBackoffDelay,
  retryWithBackoff,
} from './retry-with-backoff.helper';

const transientError = new Error('temporarily unavailable');
const permanentError = new Error('invalid phone number');

function baseOptions(sleep = jest.fn().mockResolvedValue(undefined)) {
  return {
    retries: 3,
    baseDelayMs: 100,
    maxDelayMs: 1_000,
    shouldRetry: (error: unknown) => error === transientError,
    sleep,
    random: () => 0.5,
  };
}

describe('computeBackoffDelay', () => {
  it('doubles the delay cap on each attempt', () => {
    const max = () => 0.999999;

    expect(computeBackoffDelay(1, 100, 10_000, max)).toBe(99);
    expect(computeBackoffDelay(2, 100, 10_000, max)).toBe(199);
    expect(computeBackoffDelay(3, 100, 10_000, max)).toBe(399);
  });

  it('never exceeds the max delay', () => {
    expect(computeBackoffDelay(20, 100, 1_000, () => 0.999999)).toBe(999);
  });

  it('applies full jitter between 0 and the cap', () => {
    expect(computeBackoffDelay(3, 100, 10_000, () => 0)).toBe(0);
    expect(computeBackoffDelay(3, 100, 10_000, () => 0.5)).toBe(200);
  });
});

describe('retryWithBackoff', () => {
  it('returns the result without waiting when the first attempt works', async () => {
    const options = baseOptions();
    const operation = jest.fn().mockResolvedValue('ok');

    await expect(retryWithBackoff(operation, options)).resolves.toBe('ok');
    expect(operation).toHaveBeenCalledTimes(1);
    expect(options.sleep).not.toHaveBeenCalled();
  });

  it('retries transient errors with growing delays until it succeeds', async () => {
    const options = baseOptions();
    const operation = jest
      .fn()
      .mockRejectedValueOnce(transientError)
      .mockRejectedValueOnce(transientError)
      .mockResolvedValue('ok');

    await expect(retryWithBackoff(operation, options)).resolves.toBe('ok');
    expect(operation).toHaveBeenCalledTimes(3);
    expect(options.sleep).toHaveBeenNthCalledWith(1, 50);
    expect(options.sleep).toHaveBeenNthCalledWith(2, 100);
  });

  it('gives up after the configured number of retries', async () => {
    const options = baseOptions();
    const operation = jest.fn().mockRejectedValue(transientError);

    await expect(retryWithBackoff(operation, options)).rejects.toBe(
      transientError,
    );
    expect(operation).toHaveBeenCalledTimes(4);
    expect(options.sleep).toHaveBeenCalledTimes(3);
  });

  it('does not retry errors that are not transient', async () => {
    const options = baseOptions();
    const operation = jest.fn().mockRejectedValue(permanentError);

    await expect(retryWithBackoff(operation, options)).rejects.toBe(
      permanentError,
    );
    expect(operation).toHaveBeenCalledTimes(1);
    expect(options.sleep).not.toHaveBeenCalled();
  });

  it('reports each retry through onRetry', async () => {
    const onRetry = jest.fn();
    const operation = jest
      .fn()
      .mockRejectedValueOnce(transientError)
      .mockResolvedValue('ok');

    await retryWithBackoff(operation, { ...baseOptions(), onRetry });

    expect(onRetry).toHaveBeenCalledWith(transientError, 1, 50);
  });
});
