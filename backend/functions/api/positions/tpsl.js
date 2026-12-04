import { onRequestPost as updatePositionProtection, onRequestOptions } from '../positions.js';

/**
 * Dedicated TPSL route. This route cannot be used to place a loss-side structural stop;
 * the mandatory structural stop is attached with the entry order. It only tightens
 * an existing exchange position's stop after the server verifies net profit.
 */
export async function onRequestPost(context) {
  let body;
  try {
    body = await context.request.clone().json();
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'invalid_tpsl_request' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }
  const request = new Request(context.request, {
    method: 'POST',
    body: JSON.stringify({ ...body, protective: false }),
  });
  return updatePositionProtection({ ...context, request });
}

export { onRequestOptions };
