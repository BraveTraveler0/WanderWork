import { API_BASE_URL } from './config';

const BASE_URL = API_BASE_URL;

export type Plan = 'pro' | 'premium';

function getAuthHeader(): Record<string, string> {
  try {
    const token = typeof window !== 'undefined' ? localStorage.getItem('wanderworkToken') : null;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export async function createCheckoutSession(plan: Plan, email: string): Promise<string> {
  const res = await fetch(`${BASE_URL}/stripe/create-checkout-session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
    body: JSON.stringify({ plan, email }),
  });
  if (!res.ok) {
    let msg = `Checkout failed (${res.status})`;
    try { const j = await res.json(); if (j?.message) msg = j.message; } catch {}
    throw new Error(msg);
  }
  const { url } = await res.json();
  return url;
}

export async function createTokenCheckoutSession(tokens: number, email: string): Promise<string> {
  const res = await fetch(`${BASE_URL}/stripe/create-token-checkout-session`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
    body: JSON.stringify({ tokens, email }),
  });
  if (!res.ok) {
    let msg = `Token checkout failed (${res.status})`;
    try { const j = await res.json(); if (j?.message) msg = j.message; } catch {}
    throw new Error(msg);
  }
  const { url } = await res.json();
  return url;
}

// ── PayPal (server/routes/paypalRoutes.js) ──
export type PayPalStatus = { tokens: boolean; pro: boolean; premium: boolean };
export const PAYPAL_OFF: PayPalStatus = { tokens: false, pro: false, premium: false };

// Which purchases PayPal can be used for. Off when the server can't say.
export async function getPayPalStatus(): Promise<PayPalStatus> {
  try {
    const res = await fetch(`${BASE_URL}/paypal/status`);
    return res.ok ? { ...PAYPAL_OFF, ...(await res.json()) } : PAYPAL_OFF;
  } catch {
    return PAYPAL_OFF;
  }
}

async function paypalPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${BASE_URL}/paypal/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.message || `PayPal checkout failed (${res.status})`);
  return data as T;
}

export const createPayPalTokenCheckout = async (tokens: number) => (await paypalPost<{ url: string }>('tokens', { tokens })).url;
export const createPayPalPlanCheckout = async (plan: Plan) => (await paypalPost<{ url: string }>('subscribe', { plan })).url;
export const capturePayPalOrder = (orderId: string) => paypalPost<{ status: 'added' | 'pending' | 'unpaid'; tokens?: number }>('capture', { orderId });

export async function redeemPromoCode(code: string, email: string, tokens: number): Promise<{ tokenBalance: number; added: number }> {
  const res = await fetch(`${BASE_URL}/stripe/redeem-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
    body: JSON.stringify({ code, email, tokens }),
  });
  let j: any = {};
  try { j = await res.json(); } catch {}
  if (!res.ok) throw new Error(j?.message || `Code redemption failed (${res.status})`);
  return j;
}

export async function openCustomerPortal(email: string): Promise<void> {
  const res = await fetch(`${BASE_URL}/stripe/portal`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) {
    let msg = 'Could not open billing portal';
    try { const j = await res.json(); if (j?.message) msg = j.message; } catch {}
    throw new Error(msg);
  }
  const { url } = await res.json();
  window.location.href = url;
}
