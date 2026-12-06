// Per-property settings. LeadFlow runs one deployment per hotel, so these come
// from that deployment's environment (Vercel project → Environment Variables)
// and are baked in at build time. NEXT_PUBLIC_ is fine: none of them is secret.
const pct = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v?.trim() && Number.isFinite(n) && n >= 0 ? n : fallback;
};

export const PROPERTY = {
  name: process.env.NEXT_PUBLIC_HOTEL_NAME || 'Hotel Flow Grand',
  phone: process.env.NEXT_PUBLIC_HOTEL_PHONE || '+1 (555) 123-4567',
  address: process.env.NEXT_PUBLIC_HOTEL_ADDRESS || '123 Luxury Ave, New York, NY 10001',
  roomTaxPct: pct(process.env.NEXT_PUBLIC_ROOM_TAX_PCT, 15),
  eventTaxPct: pct(process.env.NEXT_PUBLIC_EVENT_TAX_PCT, 6),
  eventGratuityPct: pct(process.env.NEXT_PUBLIC_EVENT_GRATUITY_PCT, 20),
  // Whether event tax is charged on the gratuity as well as the rental. Varies by
  // jurisdiction; set NEXT_PUBLIC_EVENT_TAX_ON_GRATUITY=false where it is not.
  eventTaxOnGratuity: process.env.NEXT_PUBLIC_EVENT_TAX_ON_GRATUITY !== 'false',
};
