// Errors that name the endpoint and model but never carry the API key.
export class ModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelError';
  }
}

export function modelError(what: string, baseURL: string, model: string, apiKey: string, error: unknown): ModelError {
  const detail = error instanceof Error ? error.message : String(error);
  // The cause is dropped on purpose: provider errors can echo request details.
  return new ModelError(`${what} failed (${baseURL}, model ${model}): ${redact(detail, apiKey)}`);
}

export function redact(text: string, secret: string): string {
  return secret ? text.replaceAll(secret, '[redacted]') : text;
}
