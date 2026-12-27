// What a typed field may be saved as. An error keeps the old value.
export type Parsed<T> = { value: T } | { error: string };

export const text = (raw: string): Parsed<string> => ({ value: raw.trim() });

export function wholeNumber(min: number, max = Number.MAX_SAFE_INTEGER) {
  return (raw: string): Parsed<number> => {
    const value = Number(raw.trim());
    if (raw.trim() && Number.isInteger(value) && value >= min && value <= max) return { value };
    return { error: max === Number.MAX_SAFE_INTEGER ? `Use a whole number, ${min} or more.` : `Use a whole number from ${min} to ${max}.` };
  };
}

// Blank means unknown.
export function optionalPercent(raw: string): Parsed<number | ''> {
  if (!raw.trim()) return { value: '' };
  const value = Number(raw.trim());
  return Number.isFinite(value) && value >= 0 && value <= 100 ? { value } : { error: 'Use a number from 0 to 100, or leave it blank.' };
}
