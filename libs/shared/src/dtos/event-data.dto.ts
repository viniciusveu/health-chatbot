import { IsEnum, IsInt, IsOptional, IsString, Matches } from 'class-validator';
import { ContextOptions } from '../enums';

export class EventDataDto {
  @IsInt()
  @IsOptional()
  eventId?: number;

  @IsEnum(ContextOptions)
  event: ContextOptions;

  // A positive integer as a string, as in HubSpot's deal property: "abc"
  // would become NaN and fail only later, in chatbot-core.
  @IsString()
  @Matches(/^[1-9]\d*$/, {
    message: 'appointmentId must be a positive integer, such as "42"',
  })
  appointmentId: string;

  @IsString()
  @IsOptional()
  patientId?: string;
}
