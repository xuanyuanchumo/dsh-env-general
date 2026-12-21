/**
 * Return true when a string contains a C0 control character or DEL (U+0000 to
 * U+001F, U+007F). Shared by URL validators and archive entry guards so the
 * forbidden byte set stays identical across runtime inputs without a control
 * character regular expression.
 */
export declare function hasControlCharacters(value: string): boolean;
