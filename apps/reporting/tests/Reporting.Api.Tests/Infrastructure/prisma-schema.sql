-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "Specialty" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "is_main" BOOLEAN NOT NULL,
    "description" TEXT,

    CONSTRAINT "Specialty_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Physician" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "crm" TEXT NOT NULL,
    "status" TEXT NOT NULL,

    CONSTRAINT "Physician_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Physician_Specialty" (
    "physician_id" INTEGER NOT NULL,
    "specialty_id" INTEGER NOT NULL,

    CONSTRAINT "Physician_Specialty_pkey" PRIMARY KEY ("physician_id","specialty_id")
);

-- CreateTable
CREATE TABLE "Patient" (
    "id" SERIAL NOT NULL,
    "national_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "birthdate" TIMESTAMP(3) NOT NULL,
    "gender" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL,
    "is_subscribed" BOOLEAN NOT NULL,

    CONSTRAINT "Patient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Ambulance" (
    "id" SERIAL NOT NULL,
    "plate_number" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "location" TEXT,

    CONSTRAINT "Ambulance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageLog" (
    "id" SERIAL NOT NULL,
    "sid" TEXT,
    "type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "context_type" TEXT,
    "appointment_id" INTEGER,
    "received_at" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "msg_content" TEXT,
    "msg_error" TEXT,
    "contact_info" TEXT,
    "patient_phone" TEXT,
    "idempotency_key" TEXT,
    "claimed_until" TIMESTAMPTZ(3),
    "claim_token" UUID,

    CONSTRAINT "MessageLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Appointment" (
    "id" SERIAL NOT NULL,
    "physician_id" INTEGER NOT NULL,
    "patient_id" INTEGER NOT NULL,
    "ambulance_id" INTEGER,
    "date_time" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL,
    "status_changed_at" TIMESTAMP(3),
    "reason" TEXT NOT NULL,

    CONSTRAINT "Appointment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Feedback" (
    "id" SERIAL NOT NULL,
    "appointment_id" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "rating" DOUBLE PRECISION NOT NULL,
    "comment" TEXT,

    CONSTRAINT "Feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Schedule" (
    "id" SERIAL NOT NULL,
    "physician_id" INTEGER NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "time_slot" INTEGER NOT NULL,
    "status" TEXT NOT NULL,

    CONSTRAINT "Schedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Appointment_Details" (
    "id" SERIAL NOT NULL,
    "appointment_id" INTEGER NOT NULL,
    "exams" TEXT,
    "prescriptions" TEXT,
    "certificates" TEXT,
    "recomendations" TEXT,
    "follow_up_date" TIMESTAMP(3),
    "details" JSONB,

    CONSTRAINT "Appointment_Details_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageDelivery" (
    "sid" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "error_code" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MessageDelivery_pkey" PRIMARY KEY ("sid")
);

-- CreateTable
CREATE TABLE "OutboxMessage" (
    "id" SERIAL NOT NULL,
    "queue" TEXT NOT NULL,
    "pattern" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "trace_context" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "lease_token" UUID,

    CONSTRAINT "OutboxMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutgoingMessage" (
    "event_id" INTEGER NOT NULL,
    "contact" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "from_event" BOOLEAN NOT NULL DEFAULT false,
    "trace_context" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutgoingMessage_pkey" PRIMARY KEY ("event_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Physician_crm_key" ON "Physician"("crm");

-- CreateIndex
CREATE UNIQUE INDEX "Patient_national_id_key" ON "Patient"("national_id");

-- CreateIndex
CREATE UNIQUE INDEX "Ambulance_plate_number_key" ON "Ambulance"("plate_number");

-- CreateIndex
CREATE UNIQUE INDEX "MessageLog_idempotency_key_key" ON "MessageLog"("idempotency_key");

-- CreateIndex
CREATE INDEX "MessageLog_patient_phone_id_idx" ON "MessageLog"("patient_phone", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Appointment_Details_appointment_id_key" ON "Appointment_Details"("appointment_id");

-- CreateIndex
CREATE INDEX "OutboxMessage_published_at_available_at_idx" ON "OutboxMessage"("published_at", "available_at");

-- CreateIndex
CREATE INDEX "OutgoingMessage_contact_event_id_idx" ON "OutgoingMessage"("contact", "event_id");

-- AddForeignKey
ALTER TABLE "Physician_Specialty" ADD CONSTRAINT "Physician_Specialty_specialty_id_fkey" FOREIGN KEY ("specialty_id") REFERENCES "Specialty"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Physician_Specialty" ADD CONSTRAINT "Physician_Specialty_physician_id_fkey" FOREIGN KEY ("physician_id") REFERENCES "Physician"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageLog" ADD CONSTRAINT "MessageLog_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "Appointment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_physician_id_fkey" FOREIGN KEY ("physician_id") REFERENCES "Physician"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment" ADD CONSTRAINT "Appointment_ambulance_id_fkey" FOREIGN KEY ("ambulance_id") REFERENCES "Ambulance"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "Appointment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Schedule" ADD CONSTRAINT "Schedule_physician_id_fkey" FOREIGN KEY ("physician_id") REFERENCES "Physician"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Appointment_Details" ADD CONSTRAINT "Appointment_Details_appointment_id_fkey" FOREIGN KEY ("appointment_id") REFERENCES "Appointment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutgoingMessage" ADD CONSTRAINT "OutgoingMessage_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "MessageLog"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
