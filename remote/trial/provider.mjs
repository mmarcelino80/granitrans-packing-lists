// Trial only. Check syntax without changing the configured credential. A match
// does not prove that the project, permissions or key are still valid.
export function validCredentialFormat(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._~+/-]+=*$/u.test(value)
    && !/^(?:Bearer|OPENAI_API_KEY=*)$/iu.test(value);
}

// Responses may echo parts of credentials, headers, document values or request
// identifiers. Read at most a small error envelope in memory. Only the closed
// set of codes below can cross the service boundary. Never relay free text.
async function category(response) {
  if (!response.body || !/^application\/json(?:\s*;|$)/iu.test(response.headers.get('content-type') ?? '')) return;
  const max = 8192;
  if (Number(response.headers.get('content-length')) > max) return;
  const reader = response.body.getReader();
  try {
    const bytes = new Uint8Array(max);
    let used = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value.length > max - used) return;
      bytes.set(value, used);
      used += value.length;
    }
    const error = JSON.parse(new TextDecoder().decode(bytes.subarray(0, used)))?.error;
    if (!error || typeof error !== 'object') return;
    const {code, type, param} = error;
    if (response.status === 401) {
      if (code === 'invalid_api_key') return 'extraction_invalid_key';
      if (code === 'ip_not_allowed' || code === 'ip_not_authorized') return 'extraction_ip_restricted';
      if (code === 'organization_not_found' || code === 'invalid_organization') return 'extraction_organization';
    }
    if (response.status === 429 && (code === 'insufficient_quota' || type === 'insufficient_quota'
      || code === 'billing_hard_limit_reached')) return 'extraction_quota';
    if (response.status === 400 || response.status === 404 || response.status === 403 || response.status === 422) {
      if (code === 'model_not_found' || code === 'model_not_available') return 'extraction_model';
      if (response.status === 403 || response.status === 404) return;
      if (code === 'invalid_json_schema' || code === 'invalid_schema'
        || param === 'text.format.schema') return 'extraction_schema';
      if (code === 'unsupported_parameter' || code === 'unknown_parameter'
        || code === 'invalid_parameter' || code === 'unsupported_value'
        || (type === 'invalid_request_error' && typeof param === 'string' && param.length)) {
        return 'extraction_parameter';
      }
    }
  } catch {
    // Invalid, interrupted or non-JSON error. Retain the HTTP classification.
  } finally {
    reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function classifyRejection(response) {
  const {status} = response;
  if (status >= 300 && status < 400) return 'extraction_redirect';
  if (status >= 500) return 'extraction_provider';
  const specific = await category(response);
  if (specific) return specific;
  switch (status) {
    case 401: return 'extraction_authentication';
    case 403: return 'extraction_permission';
    case 429: return 'extraction_busy';
    default: return 'extraction_rejected';
  }
}
