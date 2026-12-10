import { PrismaPg } from '@prisma/adapter-pg';
import { createPrismaAdapter } from './prisma-adapter';

jest.mock('@prisma/adapter-pg', () => ({ PrismaPg: jest.fn() }));

describe('createPrismaAdapter', () => {
  beforeEach(() => jest.clearAllMocks());

  it('connects with the URL and the 5 s timeout Prisma 6 had', () => {
    createPrismaAdapter('postgresql://app@db:5432/chatbot');

    expect(PrismaPg).toHaveBeenCalledWith(
      {
        connectionString: 'postgresql://app@db:5432/chatbot',
        connectionTimeoutMillis: 5_000,
      },
      { schema: undefined },
    );
  });

  it("keeps Prisma's ?schema= parameter, which pg ignores", () => {
    createPrismaAdapter('postgresql://app@db:5432/chatbot?schema=clinic');

    expect(PrismaPg).toHaveBeenCalledWith(expect.anything(), {
      schema: 'clinic',
    });
  });

  it('fails clearly when DATABASE_URL is unset', () => {
    expect(() => createPrismaAdapter(undefined)).toThrow(
      'DATABASE_URL is not set',
    );
    expect(() => createPrismaAdapter('')).toThrow('DATABASE_URL is not set');
    expect(PrismaPg).not.toHaveBeenCalled();
  });
});
