export const isPlaceholderSecret = (value: string) => /^change-?me/i.test(value.trim());

export function ingestToken(value?: string): string | undefined {
  return value?.trim() && !isPlaceholderSecret(value) ? value : undefined;
}

export function ingestHost(token?: string, bind?: string): string {
  return ingestToken(token) ? bind || '0.0.0.0' : '127.0.0.1';
}
