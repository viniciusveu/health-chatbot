import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  ValidateBy,
} from 'class-validator';
import { ContextOptions } from '../enums';
import { isIdString } from '../helpers/parse-number.helper';

export class EventDataDto {
  @IsInt()
  @IsOptional()
  eventId?: number;

  @IsEnum(ContextOptions)
  event: ContextOptions;

  // A positive integer as a string, as in HubSpot's deal property: "abc"
  // would become NaN and fail only later, in chatbot-core.
  @ValidateBy({
    name: 'isIdString',
    validator: {
      validate: isIdString,
      defaultMessage: () =>
        'appointmentId must be a positive integer up to 2147483647, written as a string such as "42"',
    },
  })
  appointmentId: string;

  @IsString()
  @IsOptional()
  patientId?: string;
}
