// Server-side validation of the mandatory welcome form and chat input.
// The browser runs the same checks for instant feedback, but only these count.

export const LIMITS = {
  nameMax: 80,
  emailMax: 254,
  phoneMax: 25,
  messageMax: 2000,
  historyTurns: 10,
};

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[A-Za-z]{2,}$/;

export function cleanText(value) {
  return typeof value === "string"
    ? value.normalize("NFKC").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim()
    : "";
}

export function validateName(raw) {
  const name = cleanText(raw).replace(/\s+/g, " ");
  if (!name) return { ok: false, error: "Please enter your full name." };
  if (name.length < 2) return { ok: false, error: "Please enter your full name." };
  if (name.length > LIMITS.nameMax) return { ok: false, error: `Name must be ${LIMITS.nameMax} characters or fewer.` };
  if (!/\p{L}/u.test(name) || /[<>{}\[\]\\\/@#$%^*=+|~`]/.test(name)) {
    return { ok: false, error: "Please enter a valid name using letters." };
  }
  return { ok: true, value: name };
}

export function validateEmail(raw) {
  const email = cleanText(raw).toLowerCase();
  if (!email) return { ok: false, error: "Please enter your email address." };
  if (email.length > LIMITS.emailMax || !EMAIL_RE.test(email) || email.includes("..")) {
    return { ok: false, error: "Please enter a valid email address, like name@example.com." };
  }
  return { ok: true, value: email };
}

export function validatePhone(raw) {
  const phone = cleanText(raw);
  if (!phone) return { ok: false, error: "Please enter your phone number." };
  if (phone.length > LIMITS.phoneMax || !/^\+?[\d\s().-]+$/.test(phone)) {
    return { ok: false, error: "Please enter a valid phone number using digits, spaces, (), - or +." };
  }
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 10 || digits.length > 15) {
    return { ok: false, error: "Please enter a valid phone number with 10 to 15 digits." };
  }
  return { ok: true, value: phone };
}

export function validateContact(body) {
  const errors = {};
  const name = validateName(body?.name);
  const email = validateEmail(body?.email);
  const phone = validatePhone(body?.phone);
  if (!name.ok) errors.name = name.error;
  if (!email.ok) errors.email = email.error;
  if (!phone.ok) errors.phone = phone.error;
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { name: name.value, email: email.value, phone: phone.value } };
}

export function validateChat(body) {
  const message = cleanText(body?.message);
  if (!message) return { ok: false, error: "Please type a question." };
  if (message.length > LIMITS.messageMax) {
    return { ok: false, error: `Messages are limited to ${LIMITS.messageMax} characters. Please shorten your question.` };
  }
  const rawHistory = Array.isArray(body?.history) ? body.history.slice(-LIMITS.historyTurns * 2) : [];
  const history = [];
  for (const turn of rawHistory) {
    const role = turn?.role === "assistant" ? "assistant" : turn?.role === "user" ? "user" : null;
    const content = cleanText(turn?.content).slice(0, 4000);
    if (role && content) history.push({ role, content });
  }
  // The API needs alternating roles starting with a user turn.
  while (history.length && history[0].role !== "user") history.shift();
  const alternating = [];
  for (const t of history) {
    if (alternating.length && alternating.at(-1).role === t.role) alternating[alternating.length - 1] = t;
    else alternating.push(t);
  }
  if (alternating.length && alternating.at(-1).role === "user") alternating.pop();
  return { ok: true, value: { message, history: alternating } };
}
