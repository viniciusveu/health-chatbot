import { isIdString, parseNonNegativeNumber } from './parse-number.helper';

describe('parseNonNegativeNumber', () => {
  it.each([
    ['3', 3],
    ['0', 0],
    [500, 500],
    ['  250 ', 250],
  ])('parses %p as %p', (value, expected) => {
    expect(parseNonNegativeNumber(value, 7)).toBe(expected);
  });

  it.each([undefined, null, '', '   ', 'abc', '-1', 'Infinity'])(
    'falls back for %p',
    (value) => {
      expect(parseNonNegativeNumber(value, 7)).toBe(7);
    },
  );
});

describe('isIdString', () => {
  it.each(['1', '42', '2147483647'])('accepts %p', (value) => {
    expect(isIdString(value)).toBe(true);
  });

  it.each([
    '',
    '0',
    '042',
    ' 42',
    '-1',
    '4.2e1',
    '2147483648',
    '12345678901',
    42,
    undefined,
  ])('rejects %p', (value) => {
    expect(isIdString(value)).toBe(false);
  });
});
