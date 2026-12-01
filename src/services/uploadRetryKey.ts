const fallbackKeys = new Map<string, string>();

const createUuid = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  throw new Error('Secure random identifiers are unavailable in this browser.');
};

const storageKey = (scope: string) => `scrolith:upload-retry:${scope}`;
const isUuidV4 = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export const getOrCreateUploadRetryKey = (scope: string): string => {
  const key = storageKey(String(scope || '').trim());
  try {
    const stored = window.sessionStorage.getItem(key);
    if (stored && isUuidV4(stored)) return stored;
    const created = createUuid();
    window.sessionStorage.setItem(key, created);
    fallbackKeys.set(key, created);
    return created;
  } catch {
    const existing = fallbackKeys.get(key);
    if (existing) return existing;
    const created = createUuid();
    fallbackKeys.set(key, created);
    return created;
  }
};

export const rotateUploadRetryKey = (scope: string): string => {
  const key = storageKey(String(scope || '').trim());
  const created = createUuid();
  fallbackKeys.set(key, created);
  try { window.sessionStorage.setItem(key, created); } catch { /* in-memory for this page only */ }
  return created;
};

export const clearUploadRetryKey = (scope: string): void => {
  const key = storageKey(String(scope || '').trim());
  fallbackKeys.delete(key);
  try { window.sessionStorage.removeItem(key); } catch { /* no persistent browser store */ }
};
