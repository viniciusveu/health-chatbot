/**
 * A patient's number is stored as area code and number, without the
 * country code (Patient.phone, "11999999999"): every patient is in Brazil.
 * A WhatsApp goes to the full number in E.164 ("+5511999999999"), which is
 * also how the send gate tells one patient from another.
 */
export function whatsAppNumberOf(localPhone: string): string {
  return '+55' + localPhone;
}

/** The number in a Twilio WhatsApp address ("whatsapp:+5511999999999") */
export function numberOfWhatsAppAddress(address: string): string {
  return address.replace(/^whatsapp:/, '');
}
