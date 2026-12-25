// Passwords, one-time codes and card details are never read, filled, tracked or saved. ID and bank numbers are shown as
// "needs you" but never saved. Pure; unit-tested.

const SECRET_LABEL =
  /\b(pass\s*-?\s*(word|code|phrase)|passwd|otp|one[-\s]*time\s*(password|code|pin)|(verification|security|auth(entication|enticator)?|2fa|mfa|sms)\s*(code|pin)|captcha|cvv2?|cvc|(credit|debit|atm)\s*card|card\s*number|(upi|mpin|atm)\s*pin)\b/i;

const ID_NUMBER_LABEL =
  /\b(aadhaa?r|pan\s*(card\s*)?(no\.?|number|details)|^pan$|passport\s*(no\.?|number)|bank\s*(account|details)|account\s*number|ifsc|social\s*security|ssn|uan)\b/i;
/** "Name (as per Aadhaar)" asks for a name; "Do you have a passport?" is a plain question. */
const NOT_THE_NUMBER = /\bname\b.*\bas\s*(per|on|in)\b|^\s*(do|are|is|have|has|did|can|will)\b/i;

const SECRET_AUTOCOMPLETE = /\b(current-password|new-password|one-time-code|cc-[a-z-]+)\b/i;

export function isSecretLabel(label: string): boolean {
  return SECRET_LABEL.test(label);
}

/** Never written to the answer bank: secrets, and government ID or bank numbers. */
export function isNeverStored(label: string): boolean {
  return isSecretLabel(label) || (ID_NUMBER_LABEL.test(label) && !NOT_THE_NUMBER.test(label));
}

/** A control whose type, name or autocomplete hint says it holds a secret, even while "show password" makes it a text box. */
export function isSecretControl(el: Element): boolean {
  if (el.getAttribute('type')?.toLowerCase() === 'password') return true;
  if (SECRET_AUTOCOMPLETE.test(el.getAttribute('autocomplete') ?? '')) return true;
  return /pass(word|wd)|\botp\b|captcha/i.test(`${el.getAttribute('name') ?? ''} ${el.id}`);
}
