// Pure session rules (no database), shared by lib/api.ts and its tests.

/** Is a token still valid for the account as it stands? False when the session
 *  was revoked (sign out everywhere, password reset, lock) or the token predates
 *  session versions and so carries none. */
export function sessionCurrent(tokenSv: number | undefined, accountSv: number): boolean {
  return typeof tokenSv === "number" && tokenSv === accountSv;
}
