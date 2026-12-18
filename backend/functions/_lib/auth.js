// Open access: no sign-in is required anywhere in the API.
// Every request is attributed to one operator identity (DEFAULT_USER_ID, default "operator"). Any Authorization header
// is ignored: a missing, expired or unrecognised token never blocks a request.

/** The identity every request runs as. Set DEFAULT_USER_ID to keep data saved under an existing owner ID. */
export function defaultUserId(env) {
  return String(env?.DEFAULT_USER_ID || '').trim() || 'operator';
}

/** Never returns an error: callers' `if (auth.error)` branches stay in place but are no longer reachable. */
export async function requireUser(request, env) {
  return { uid: defaultUserId(env), claims: {}, open: true };
}
