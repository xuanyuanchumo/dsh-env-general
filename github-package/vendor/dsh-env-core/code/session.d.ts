/** Run one operation with the calling session attached, if the host supplied one. */
export declare function runWithSession<T>(session: object | undefined, run: () => T): T;
/** Session attached to the current asynchronous operation, if any. */
export declare function currentSession(): object | undefined;
