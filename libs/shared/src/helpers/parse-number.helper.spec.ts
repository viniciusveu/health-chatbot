import { parseNonNegativeNumber } from './parse-number.helper';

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
