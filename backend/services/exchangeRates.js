let cachedRates;
let cachedAt = 0;

export async function exchangeRates(policy) {
  const configured = policy.exchangeRates || {};
  if (configured.USD > 0 && configured.EUR > 0) return { ...configured, INR: 1 };
  if (cachedRates && Date.now() - cachedAt < 3600000) return cachedRates;
  // 503 tells the submitter this is temporary, not a problem with their claim.
  const unavailable = () => Object.assign(new Error('Exchange rates are unavailable. Retry or submit amounts in INR.'), { status: 503 });
  let data;
  try {
    const response = await fetch('https://api.frankfurter.dev/v1/latest?base=INR&symbols=USD,EUR', { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw unavailable();
    data = await response.json();
  } catch (error) {
    if (error.status) throw error;
    console.error('Exchange rate lookup failed:', error);
    throw unavailable();
  }
  if (!(data?.rates?.USD > 0) || !(data?.rates?.EUR > 0)) throw unavailable();
  cachedRates = { INR: 1, USD: 1 / data.rates.USD, EUR: 1 / data.rates.EUR };
  cachedAt = Date.now();
  return cachedRates;
}
