const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

function cleanString(value, maxLength = 500) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLength);
}

function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && EMAIL_REGEX.test(email.trim());
}

function isValidPassword(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 128;
}

function isValidDate(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_REGEX.test(dateStr)) return false;
  const parsed = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === dateStr;
}

function isValidTime(timeStr) {
  return typeof timeStr === 'string' && TIME_REGEX.test(timeStr);
}

function isFutureOrTodayDateTime(dateStr, timeStr) {
  if (!isValidDate(dateStr) || !isValidTime(timeStr)) return false;
  const candidate = new Date(`${dateStr}T${timeStr}:00`);
  const now = new Date();
  // Allow a small 5-minute buffer for immediate same-slot demos
  return candidate.getTime() >= now.getTime() - 5 * 60 * 1000;
}

function parsePositiveInt(value) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function normalizeBooleanInt(value, fallback = 0) {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === 1 || value === '1' || value === 'true') return 1;
  if (value === 0 || value === '0' || value === 'false') return 0;
  return fallback;
}

function validateSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    return { error: 'At least one instruction step is required.' };
  }
  if (steps.length > 12) {
    return { error: 'Maximum of 12 steps per instruction.' };
  }
  const allowedIcons = new Set([
    'pill', 'clock', 'water', 'food', 'calendar', 'check',
    'alert', 'heart', 'stethoscope', 'clipboard', 'phone', 'eye', 'rest', 'info',
  ]);
  const sanitized = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i] || {};
    const title = cleanString(step.title, 120);
    const detail = cleanString(step.detail, 600);
    const timing = cleanString(step.timing || '', 80);
    const icon = allowedIcons.has(step.icon) ? step.icon : 'info';
    if (!title || !detail) {
      return { error: `Step ${i + 1} must include both a title and a description.` };
    }
    sanitized.push({ icon, title, detail, timing });
  }
  return { steps: sanitized };
}

function safeJsonParse(raw, fallback = []) {
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

module.exports = {
  cleanString,
  isValidEmail,
  isValidPassword,
  isValidDate,
  isValidTime,
  isFutureOrTodayDateTime,
  parsePositiveInt,
  normalizeBooleanInt,
  validateSteps,
  safeJsonParse,
};
