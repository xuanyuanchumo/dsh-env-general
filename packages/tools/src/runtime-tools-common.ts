/** Shared runtime id parameter schema for runtime tools. */
export const runtimeIdParam = {
  type: "string" as const,
  description: "Runtime id, for example node, python, go or rust.",
  required: true as const,
};
