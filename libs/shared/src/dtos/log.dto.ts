import { ContextOptions, LogStatus, LogType } from '../enums';

export class LogDto {
  id?: number;
  sid?: string;
  type: LogType;
  status: LogStatus;
  contextType?: ContextOptions;
  appointmentId?: number;
  receivedAt: Date;
  sentAt?: Date;
  msgContent?: string;
  msgError?: string;
  contactInfo?: string;
  /** The patient's WhatsApp number in E.164, from when the row was created */
  patientPhone?: string;
  idempotencyKey?: string;
}
