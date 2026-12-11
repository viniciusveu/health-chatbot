import { Injectable, Logger } from '@nestjs/common';
import { TextGenerator } from '../ports/text-generator.port';
import { EventDataDto, MessageDataDto } from '@app/shared/dtos';
import { describeError, stackFrames } from '@app/shared/helpers';
import { AppointmentRepository } from '../../infrastructure/repositories/appointment.repository';
import { OutboxRelay, sendMessage } from '@app/outbox';
import { LoggingService } from '@app/logging';
import { ContextOptions } from '@app/shared/enums';
import { staleReason } from '../event-relevance';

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

      // A late or replayed event whose message no longer applies is skipped,
      // before the LLM is called.
      const stale = staleReason(
        ContextOptions.CONFIRM_APPOINTMENT,
        appointment,
        {
          now: new Date(),
          receivedAt: (await this.loggingService.findById(data.eventId))
            ?.receivedAt,
        },
      );
      if (stale) {
        this.logger.log(`Event ${data.eventId} skipped: ${stale}`);
        await this.loggingService.eventSkipped(data.eventId);
        return;
      }

      const textPrompt = `Generate a short, natural-sounding WhatsApp message in Portuguese, asking the patient if they want to confirm their upcoming appointment with Sim or Não. 
        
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
