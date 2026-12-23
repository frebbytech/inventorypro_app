export const MIN_PASSWORD_LENGTH = 10;

/** Passwords that appear at the top of leaked lists, and ones made from this app's name. */
const COMMON_PASSWORDS = new Set([
  "0123456789", "1234567890", "12345678910", "123456789a", "123456789q", "1q2w3e4r5t",
  "1q2w3e4r5t6y", "1qaz2wsx3edc", "987654321a", "9876543210", "abc123456789", "abcd123456",
  "abcdefghij", "abcdefghijk", "admin12345", "admin123456", "administrator", "adminadmin",
  "asdfghjkl1", "asdfghjkl;", "basketball", "changeme123", "football123", "iloveyou12",
  "iloveyou123", "inventorypro", "inventorypro1", "inventorypro123", "letmein123",
  "manchester", "password10", "password11", "password12", "password123", "password1234",
  "password12345", "password2025", "password2026", "passwordpassword", "princess12",
  "princess123", "q1w2e3r4t5", "qazwsxedcr", "qwerty1234", "qwerty12345", "qwerty123456",
  "qwertyqwerty", "qwertyuiop", "qwertyuiop1", "qwertyuiop123", "sunshine12", "sunshine123",
  "superman12", "superman123", "welcome123", "welcome1234", "zaq12wsxcde3", "zxcvbnm123",
]);

/** Why a new password is refused, or null when it can be used. */
export function getPasswordProblem(
  password: string,
  owner: { username?: string | null; email?: string | null } = {},
): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  // bcrypt ignores everything after 72 bytes.
  if (new TextEncoder().encode(password).length > 72) {
    return "Password must be at most 72 characters long.";
  }
  const simplified = password.trim().toLowerCase();
  if (
    COMMON_PASSWORDS.has(simplified) ||
    new Set(simplified).size < 4 ||
    simplified === owner.username?.trim().toLowerCase() ||
    simplified === owner.email?.trim().toLowerCase()
  ) {
    return "This password is easy to guess. Choose another one.";
  }
  return null;
}
