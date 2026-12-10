import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ContextOptions } from '../enums';
import { EventDataDto } from './event-data.dto';

async function errorsFor(appointmentId: unknown): Promise<string[]> {
  const dto = plainToInstance(EventDataDto, {
    event: ContextOptions.APPOINTMENT_CREATED,
    appointmentId,
  });
  const errors = await validate(dto);
  return errors.map((error) => error.property);
}

describe('EventDataDto', () => {
  it.each(['1', '42', '2147483647'])('accepts appointmentId %p', async (id) => {
    expect(await errorsFor(id)).toEqual([]);
  });

  it.each([
    'abc',
    '',
    '0',
    '042',
    '-1',
    '1.5',
    ' 42',
    '42 ',
    '2147483648',
    '99999999999',
    42,
  ])('rejects appointmentId %p', async (id) => {
    expect(await errorsFor(id)).toEqual(['appointmentId']);
  });
});
