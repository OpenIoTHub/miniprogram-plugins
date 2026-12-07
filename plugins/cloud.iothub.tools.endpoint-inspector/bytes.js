'use strict';

// Conversions between what the user types and the bytes that go over the wire.
const Bytes = {
  /** Parses "48 65 6c 6c 6f", "48656c6c6f" or "0x48,0x65"; null when it is not hex. */
  fromHex(text) {
    const digits = text.replace(/0x/gi, '').replace(/[\s,:-]/g, '');
    if (digits.length === 0 || digits.length % 2 !== 0 || /[^0-9a-f]/i.test(digits)) return null;
    const bytes = new Uint8Array(digits.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(digits.substr(i * 2, 2), 16);
    }
    return bytes;
  },

  toHex(bytes) {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(' ');
  },

  fromText(text) {
    return new TextEncoder().encode(text);
  },

  /** Text when the bytes are printable UTF-8, otherwise hex. */
  describe(bytes) {
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (error) {
      return Bytes.toHex(bytes);
    }
    // Control characters other than tab, line feed and carriage return mean binary data.
    return /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text) ? Bytes.toHex(bytes) : text;
  },
};
