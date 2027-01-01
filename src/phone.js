import { parsePhoneNumberFromString } from "libphonenumber-js/max";

export function normalizeInternationalPhone(value) {
  const input = typeof value === "string" ? value.trim() : "";
  if (!input) return null;
  if (!input.startsWith("+")) {
    throw new Error("Include the international country code, for example +91 87922 40757.");
  }
  const phone = parsePhoneNumberFromString(input, { extract: false });
  if (!phone?.isValid()) {
    throw new Error("Enter a valid phone number with its international country code.");
  }
  return phone.number;
}
