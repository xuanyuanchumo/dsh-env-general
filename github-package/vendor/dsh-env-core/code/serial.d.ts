/**
 * Minimal promise queue used to serialize state commits. JavaScript is
 * single-threaded, but an `await` inside a commit lets a second caller read the
 * same plan before the first one removes it. One queue per service keeps the
 * revision, journal and snapshot writes in one order without blocking reads.
 */
export declare class SerialQueue {
    private tail;
    run<T>(task: () => Promise<T>): Promise<T>;
}
