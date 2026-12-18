/**
 * Structured JSON log line. Never pass tokens, passphrases, raw client IPs,
 * dataURLs, or other secret payload fields in `fields`.
 */
export const logEvent = (
  event: string,
  fields: Record<string, unknown> = {}
): void => {
  console.log(JSON.stringify({ event, ...fields }));
};

export const logError = (
  event: string,
  fields: Record<string, unknown> = {}
): void => {
  console.error(JSON.stringify({ event, ...fields }));
};
