import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from './auth.service';

const JWT_SECRET = 'test-jwt-secret';
const CLIENT_ID = 'crm-integration';
const CLIENT_SECRET = 's3cr3t-value';

function buildService(env: Record<string, string>) {
  const jwtService = new JwtService({ secret: JWT_SECRET });
  const configService = {
    getOrThrow: (key: string) => {
      if (!env[key]) throw new Error(`Missing ${key}`);
      return env[key];
    },
  } as unknown as ConfigService;

  return { service: new AuthService(jwtService, configService), jwtService };
}

describe('AuthService', () => {
  const env = { AUTH_CLIENT_ID: CLIENT_ID, AUTH_CLIENT_SECRET: CLIENT_SECRET };

  it('issues a JWT for valid client credentials', () => {
    const { service, jwtService } = buildService(env);

    const token = service.login(CLIENT_ID, CLIENT_SECRET);

    expect(jwtService.verify(token)).toMatchObject({ sub: CLIENT_ID });
  });

  it('rejects an unknown client id', () => {
    const { service } = buildService(env);

    expect(() => service.login('someone-else', CLIENT_SECRET)).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects a wrong client secret', () => {
    const { service } = buildService(env);

    expect(() => service.login(CLIENT_ID, 'wrong-secret')).toThrow(
      UnauthorizedException,
    );
  });

  it('rejects missing credentials', () => {
    const { service } = buildService(env);

    expect(() => service.login(undefined, undefined)).toThrow(
      UnauthorizedException,
    );
  });

  it('fails closed when the credentials are not configured', () => {
    const { service } = buildService({});

    expect(() => service.login(CLIENT_ID, CLIENT_SECRET)).toThrow(
      'Missing AUTH_CLIENT_ID',
    );
  });
});
