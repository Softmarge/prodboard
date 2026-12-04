// The platform-owner allowlist. Owners are defined by OPS_OWNER_EMAILS
// (comma-separated) on each environment; changing it is a deliberate deploy-level
// change (FRD F-OPS-AUTH-1). Being on the list is necessary but not sufficient:
// the PlatformOwner record must also exist and have TOTP enrolled.

export function ownerEmails(): string[] {
  return (process.env.OPS_OWNER_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isAllowlisted(email: string): boolean {
  const e = (email || "").trim().toLowerCase();
  return !!e && ownerEmails().includes(e);
}
