import type { Ui } from "./types.js";

type CallTool = Ui["callTool"];

/**
 * Poll a background runtime job until it leaves the running state.
 * There is no fixed tick budget: large archives (JDK, Python) can legitimately
 * take many minutes. The caller's AbortSignal ends observation without
 * cancelling the job itself.
 */
export async function waitForJob(
  callTool: CallTool,
  jobId: string,
  signal: AbortSignal,
  onJob?: (job: any) => void,
): Promise<any> {
  let last: any = null;
  for (;;) {
    if (signal.aborted) return last;
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (signal.aborted) return last;
    const result = await callTool("runtime_job", { action: "get", jobId }, { signal });
    if (signal.aborted) return last;
    last = result?.job;
    onJob?.(last);
    if (!last || last.status !== "running") return last;
  }
}

export function jobOutcomeError(job: any, fallback = "安装失败"): string {
  if (!job) return fallback;
  return job.error?.message || fallback;
}
