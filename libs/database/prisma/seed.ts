/**
 * Sample data for a local run: one physician, one patient and one pending
 * appointment for tomorrow, so the events in requests.http have something to
 * act on.
 *
 *   SEED_PATIENT_PHONE=11999999999 npx prisma db seed
 *
 * SEED_PATIENT_PHONE is the WhatsApp number that will receive the messages:
 * area code and number, without +55 (chatbot-core adds it). Running the seed
 * again reuses the physician and the patient and adds a new appointment.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
});

async function main(): Promise<void> {
  const phone = process.env.SEED_PATIENT_PHONE?.replace(/\D/g, '');
  if (!phone || phone.length < 10 || phone.length > 11) {
    throw new Error(
      'Set SEED_PATIENT_PHONE to the WhatsApp number that will receive the messages, ' +
        'with area code and without +55 (e.g. 11999999999).',
    );
  }

  const physician = await prisma.physician.upsert({
    where: { crm: 'CRM-SP-000001' },
    update: {},
    create: {
      name: 'Dra. Helena Prado',
      phone: '1130000000',
      email: 'helena.prado@clinica.example',
      crm: 'CRM-SP-000001',
      status: 'ACTIVE',
    },
  });

  const patient = await prisma.patient.upsert({
    where: { national_id: '00000000191' },
    update: { phone },
    create: {
      national_id: '00000000191',
      name: 'Ana Souza',
      phone,
      email: 'ana.souza@example.com',
      birthdate: new Date('1990-05-20'),
      gender: 'F',
      address: 'Rua Exemplo, 100 - São Paulo/SP',
      is_active: true,
      is_subscribed: true,
    },
  });

  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 30, 0, 0);

  const appointment = await prisma.appointment.create({
    data: {
      physician_id: physician.id,
      patient_id: patient.id,
      date_time: tomorrow,
      status: 'PENDING',
      reason: 'Consulta de rotina',
    },
  });

  console.log(
    `Seeded appointment ${appointment.id} for ${patient.name} (${phone}) on ${tomorrow.toISOString()}. ` +
      `Use "appointmentId": "${appointment.id}" in requests.http.`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
