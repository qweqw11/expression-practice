// Credentials stay in the local service's environment, never in health responses.
export function localProvider(env = process.env) {
  if (!env.DEEPSEEK_API_KEY?.trim()) return null;
  return { baseUrl: 'https://api.deepseek.com', model: env.DEEPSEEK_MODEL || 'deepseek-flash', apiKey: env.DEEPSEEK_API_KEY.trim() };
}

export function publicProvider(provider) {
  return provider ? { baseUrl: provider.baseUrl, model: provider.model } : null;
}

export function resolveProvider(requested, configured) {
  if (requested?.apiKey) return requested;
  if (!configured) return requested;
  // Never attach the server credential to a different address supplied by a client.
  if (requested?.baseUrl && requested.baseUrl.replace(/\/$/, '') !== configured.baseUrl) {
    throw new Error('本机密钥只用于 DeepSeek 官方地址；其他地址请单独填写密钥。');
  }
  return { ...configured, model: requested?.model || configured.model };
}
