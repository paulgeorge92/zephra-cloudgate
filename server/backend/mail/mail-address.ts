export function mailAddress(value: unknown): string | undefined {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email)) {
    const [local, domain] = email.split('@');
    if (local.length <= 64 && !local.startsWith('.') && !local.endsWith('.') && !local.includes('..') &&
      domain.split('.').every(label => label.length <= 63 && !label.startsWith('-') && !label.endsWith('-'))) return email;
  }
}
