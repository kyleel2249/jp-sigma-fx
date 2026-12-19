// Constant-time check of the scheduler token. Shared by the scheduled research, economic-refresh and data-health routes.
// The token (DEPT_RUNNER_TOKEN) must be at least 32 characters and arrives in the x-gold-scheduler-token header.
export function schedulerAuthorised(request, env) {
  const expected = env?.DEPT_RUNNER_TOKEN;
  const supplied = request.headers.get('x-gold-scheduler-token') || '';
  if (typeof expected !== 'string' || expected.length < 32 || supplied.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < supplied.length; i++) diff |= supplied.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
