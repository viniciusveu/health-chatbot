import { Injectable, Logger } from '@nestjs/common';
import { TextGenerator } from '../ports/text-generator.port';
import { EventDataDto, MessageDataDto } from '@app/shared/dtos';
import { describeError, stackFrames } from '@app/shared/helpers';
import { AppointmentRepository } from '../../infrastructure/repositories/appointment.repository';
import { OutboxRelay, sendMessage } from '@app/outbox';
import { LoggingService } from '@app/logging';

@Injectable()
export class ConfirmAppointmentUseCase {
  private readonly logger = new Logger(ConfirmAppointmentUseCase.name);

  constructor(
    private readonly appointmentRepository: AppointmentRepository,
    private readonly loggingService: LoggingService,
    private readonly outboxRelay: OutboxRelay,
    private readonly generativeAI: TextGenerator,
  ) {}

  async execute(data: EventDataDto): Promise<void> {
    try {
      const appointment = await this.appointmentRepository.getAppointmentById(
        data.appointmentId,
      );

      if (!appointment) {
        throw new Error('Agendamento não encontrado.');
      }

      const textPrompt = `Generate a short, natural-sounding WhatsApp message in Portuguese, askink the patient if they want to confirm the tomorrow appointment with Sim or Não. 
        
        Use the following details:
        - Patient's first name: ${appointment.Patient.name}
        - Appointment date and time: ${appointment.date_time}
        - Patient's gender: ${appointment.Patient.gender} (use this to make the message more natural)
        - Patient's age: ${appointment.Patient.age} 
        
        The message should be friendly yet professional and must not contain sensitive or personal data.
        Let the patient know that they can reach out if they need to reschedule or have any questions.

        End the message with the contact number for assistance (0500).`;

      const generatedMessage =
        await this.generativeAI.generateContent(textPrompt);

      // The outcome and the WhatsApp to send are saved together (outbox).
      await this.loggingService.eventProcessed(
        {
          id: data.eventId,
          contactInfo: appointment.Patient.phone,
          msgContent: generatedMessage,
        },
        () => [
          sendMessage(
            new MessageDataDto(
              generatedMessage,
              appointment.Patient.phone,
              data.eventId,
            ),
          ),
        ],
      );
      this.outboxRelay.nudge();
    } catch (error) {
      // The full error goes to MessageLog: it can quote the patient's data.
      this.logger.error(
        `Event ${data.eventId} failed (${describeError(error)})`,
        stackFrames(error),
      );
      await this.loggingService.eventProcessed({
        id: data.eventId,
        msgError: `${error}`,
      });
    }
  }
}
