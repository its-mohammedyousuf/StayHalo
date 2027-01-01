import test from "node:test";
import assert from "node:assert/strict";
import { normalizeInternationalPhone } from "../src/phone.js";

test("normalizes valid Indian and international numbers to E.164", () => {
  assert.equal(normalizeInternationalPhone("+91 87922 40757"), "+918792240757");
  assert.equal(normalizeInternationalPhone("+1 213 373 4253"), "+12133734253");
  assert.equal(normalizeInternationalPhone(""), null);
});

test("rejects numbers without a country code and invalid numbering-plan values", () => {
  assert.throws(() => normalizeInternationalPhone("8792240757"), /country code/);
  assert.throws(() => normalizeInternationalPhone("+91 123"), /valid phone number/);
  assert.throws(() => normalizeInternationalPhone("+999 12345678"), /valid phone number/);
});
