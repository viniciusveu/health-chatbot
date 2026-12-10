import { Test, TestingModule } from '@nestjs/testing';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

describe('AuthController', () => {
  let controller: AuthController;
  const mockAuthService = { login: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: mockAuthService }],
    }).compile();

    controller = module.get<AuthController>(AuthController);
  });

  it('returns the token issued for the client credentials', () => {
    mockAuthService.login.mockReturnValueOnce('signed.jwt.token');

    const result = controller.login({
      clientId: 'crm-integration',
      clientSecret: 's3cr3t-value',
    });

    expect(mockAuthService.login).toHaveBeenCalledWith(
      'crm-integration',
      's3cr3t-value',
    );
    expect(result).toEqual({ access_token: 'signed.jwt.token' });
  });
});
