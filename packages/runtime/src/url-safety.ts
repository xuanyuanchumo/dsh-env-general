/**
 * Return true when a string contains a C0 control character or DEL (U+0000 to
 * U+001F, U+007F). Shared by URL validators and archive entry guards so the
 * forbidden byte set stays identical across runtime inputs without a control
 * character regular expression.
 */
export function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}
