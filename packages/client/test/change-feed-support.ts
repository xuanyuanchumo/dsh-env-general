import { rm } from "node:fs/promises";
import type { ServerResponse } from "node:http";

export const temporary: string[] = [];

export async function cleanupTemporary(): Promise<void> {
  await Promise.all(
    temporary
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })),
  );
}

export function response(): { res: ServerResponse; frames: string[] } {
  const frames: string[] = [];
  const res = {
    writableEnded: false,
    destroyed: false,
    write(chunk: string): boolean {
      frames.push(String(chunk));
      return true;
    },
    end(): void {
      this.writableEnded = true;
    },
  };
  return { res: res as unknown as ServerResponse, frames };
}
