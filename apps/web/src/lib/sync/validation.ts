// Client-side validation and normalization for Goosh account flows. These
// checks mirror the server rules so users get immediate feedback; Supabase and
// the edge functions remain authoritative.

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 72;
export const MAX_DISPLAY_NAME_LENGTH = 60;

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateEmail(raw: string): string | null {
  const email = normalizeEmail(raw);
  if (
    email.length < 3 ||
    email.length > 254 ||
    !EMAIL_PATTERN.test(email)
  ) {
    return 'Enter a valid email address.';
  }
  return null;
}

export function normalizeInviteEmail(raw: string): string | null {
  const email = normalizeEmail(raw);
  return validateEmail(email) === null ? email : null;
}

export function validatePassword(raw: string): string | null {
  if (raw.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters for your password.`;
  }
  if (raw.length > MAX_PASSWORD_LENGTH) {
    return `Use at most ${MAX_PASSWORD_LENGTH} characters for your password.`;
  }
  if (!/\S/.test(raw)) {
    return 'Enter a password.';
  }
  return null;
}

export function validatePasswordConfirmation(
  password: string,
  confirmation: string,
): string | null {
  if (password !== confirmation) {
    return 'Passwords don’t match.';
  }
  return null;
}

export function normalizeDisplayName(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, '')
    .replace(/[<>]/g, '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function validateDisplayName(raw: string): string | null {
  const name = normalizeDisplayName(raw);
  if (name.length < 1 || name.length > MAX_DISPLAY_NAME_LENGTH) {
    return `Use 1–${MAX_DISPLAY_NAME_LENGTH} characters for your display name.`;
  }
  return null;
}

export function validateVerificationCode(raw: string): string | null {
  const code = raw.trim();
  if (!/^[0-9A-Za-z-]{4,32}$/.test(code)) {
    return 'Enter the code from your email.';
  }
  return null;
}
