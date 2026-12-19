const fail = (code: string): Error => Object.assign(new Error(code), {code});
const CHUNK_SIZE = 0x8000;

export const base64 = (bytes: Uint8Array): string => {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    parts.push(
      String.fromCharCode(...bytes.subarray(offset, offset + CHUNK_SIZE)),
    );
  }
  return btoa(parts.join(''));
};

export const unbase64 = (text: string): Uint8Array => {
  let binary: string;
  try {
    binary = atob(text);
  } catch {
    throw fail('INVALID_BASE64');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (base64(bytes) !== text) throw fail('INVALID_BASE64');
  return bytes;
};

export async function sha256(bytes: Uint8Array): Promise<string> {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)),
    ),
  ]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}
