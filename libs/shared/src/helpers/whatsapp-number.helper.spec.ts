import {
  numberOfWhatsAppAddress,
  whatsAppNumberOf,
} from './whatsapp-number.helper';

describe('WhatsApp numbers', () => {
  it('adds the country code to a stored patient number', () => {
    expect(whatsAppNumberOf('11999999999')).toBe('+5511999999999');
  });

  it('reads the number of a Twilio WhatsApp address', () => {
    expect(numberOfWhatsAppAddress('whatsapp:+5511999999999')).toBe(
      '+5511999999999',
    );
  });

  it('gives both in the same form, so a patient has one key', () => {
    expect(whatsAppNumberOf('11999999999')).toBe(
      numberOfWhatsAppAddress('whatsapp:+5511999999999'),
    );
  });
});
