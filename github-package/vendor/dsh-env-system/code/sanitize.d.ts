/** Remove credentials from a child-process environment. */
export declare function sanitizeEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
/** True when a variable name looks like a credential. */
export declare function isSecretName(key: string): boolean;
