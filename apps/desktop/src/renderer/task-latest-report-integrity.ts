/** Optional, additive host field; undefined and null both remain compatible. */
export function validateTaskLatestReport(value: unknown): void {
  if (value === undefined || value === null) return;
  const fail = () => { throw new Error("Task latest report is invalid."); };
  if (typeof value !== "object" || Array.isArray(value)) return fail();
  const report = value as Record<string, unknown>;
  if (typeof report.messageId !== "string" || report.messageId.trim().length === 0 ||
    !Number.isSafeInteger(report.sequence) || (report.sequence as number) <= 0 ||
    (report.agentId !== null && typeof report.agentId !== "string") ||
    (report.agentName !== null && typeof report.agentName !== "string") ||
    typeof report.createdAt !== "string" || !Number.isFinite(Date.parse(report.createdAt)) ||
    typeof report.contentPreview !== "string" || report.contentPreview.length > 360) return fail();
  // The retained-message count is not a sequence ceiling after message retention.
  for (let index = 0; index < report.contentPreview.length; index += 1) {
    const unit = report.contentPreview.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = report.contentPreview.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return fail();
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return fail();
  }
}
