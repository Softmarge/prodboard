import crypto from "crypto";
import { authenticator } from "otplib";
import QRCode from "qrcode";

// RFC 6238 TOTP, 6 digits, 30s step, SHA-1 (max authenticator compatibility),
// accept the current step +/- 1 for drift (FRD F-OPS-2FA-1).
authenticator.options = { window: 1, digits: 6, step: 30 };

const ISSUER = "ProdBoard Ops";

export function generateTotpSecret(): string {
  return authenticator.generateSecret(); // base32
}

export function totpKeyUri(email: string, secret: string): string {
  return authenticator.keyuri(email, ISSUER, secret);
}

export async function totpQrDataUrl(email: string, secret: string): Promise<string> {
  return QRCode.toDataURL(totpKeyUri(email, secret), { margin: 1, width: 220 });
}

function currentStep(): number {
  return Math.floor(Date.now() / 1000 / 30);
}

// Verify a code and return the step it matched, so the caller can reject reuse
// of a step already used (lastStep). Returns null when the code is wrong.
export function verifyTotp(token: string, secret: string, lastStep?: number | null): { step: number } | null {
  const delta = authenticator.checkDelta(token, secret); // -1 | 0 | 1 | null
  if (delta === null || delta === undefined) return null;
  const step = currentStep() + delta;
  if (lastStep != null && step <= lastStep) return null; // replay of a used step
  return { step };
}

// 10 single-use codes, 10 chars each, unambiguous alphabet. Shown once.
export function generateRecoveryCodes(): string[] {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no I,L,O,0,1
  const out: string[] = [];
  for (let i = 0; i < 10; i++) {
    let code = "";
    for (let j = 0; j < 10; j++) code += alphabet[crypto.randomInt(0, alphabet.length)];
    out.push(code);
  }
  return out;
}

export function normalizeRecovery(input: string): string {
  return (input || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
