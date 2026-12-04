import crypto from "crypto";

// AES-256-GCM for the TOTP secret at rest, so a database leak alone does not
// expose authenticator seeds (FRD F-OPS-2FA-1). The key comes from the env var
// OPS_TOTP_KEY; we hash it to 32 bytes so any sufficiently long random string
// works (e.g. `openssl rand -base64 32`).

function key(): Buffer {
  const raw = process.env.OPS_TOTP_KEY;
  if (!raw || raw.length < 16) {
    throw new Error("OPS_TOTP_KEY is not set (or too short).");
  }
  return crypto.createHash("sha256").update(raw).digest();
}

// Returns base64 of iv(12) | authTag(16) | ciphertext.
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ct]).toString("base64");
}

export function sha256hex(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}

export function decryptSecret(packed: string): string {
  const buf = Buffer.from(packed, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ct = buf.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}
