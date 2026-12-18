// Analyst-facing text for reason codes, copied from config/reason_codes.yaml (reasons-2026.12.17-1).
// platform-api does not serve the catalogue yet; keep this in step with the YAML until it does.
export const REASONS: Record<string, string> = {
  VELOCITY_CARD: 'High recent transaction velocity on the card',
  VELOCITY_CARD_REGION: 'High velocity on card and billing region',
  VELOCITY_UID: 'High velocity on card, region and email identity',
  AMOUNT_PATTERN: 'Transaction amount pattern',
  AMOUNT_VS_HISTORY: 'Amount unusual versus card history',
  CARD_HISTORY: 'Card history (age, recency, count)',
  NEW_DEVICE: 'Device not previously seen for this card',
  EMAIL_RISK: 'Email domain risk or first-seen email domain',
  DEVICE_RISK: 'Device type or device risk',
  LOCATION_RISK: 'Billing region, distance or region change',
  PRODUCT_RISK: 'Product type risk',
  CARD_PROFILE: 'Card attributes (issuer, type)',
  TIME_PATTERN: 'Time-of-day pattern (relative)',
  VENDOR_SIGNALS: 'IEEE-CIS vendor aggregate signals (demonstrator only)',
  RULE_CARD_VELOCITY: 'Rule: card velocity above limit',
  RULE_UID_VELOCITY: 'Rule: identity velocity above limit',
  RULE_AMOUNT_VS_HISTORY: 'Rule: amount above k × profile median',
  RULE_REGION_CHANGE: 'Rule: billing region changed versus profile',
  RULE_NEW_DEVICE: 'Rule: first-seen device for card',
  RULE_NEW_EMAIL: 'Rule: first-seen email domain for card',
  RULE_PRODUCT_AMOUNT: 'Rule: high-risk product type with high amount',
  RULE_HIGH_AMOUNT: 'Rule: very high amount',
  RULE_MERCHANT_RISK: 'Rule: merchant risk (no data source yet)',
  RULE_IP_RISK: 'Rule: IP risk (no data source yet)',
  LIST_BLOCK: 'Entity is on the block list',
  LIST_ALLOW: 'Entity is on the allow list',
  DEGRADED_POLICY: 'Model unavailable; decided by rules, lists and amount band',
};

export const reasonText = (code: string) => REASONS[code] ?? code.replaceAll('_', ' ').toLowerCase();

export const DEGRADED_TEXT: Record<string, string> = {
  MODEL_SKIPPED: 'Model skipped: the 50 ms deadline ran short, so policy decided from rules, lists and amount band.',
  FEATURES_UNAVAILABLE: 'Online features could not be read; policy decided from lists and amount band.',
  DB_UNAVAILABLE: 'The feature store was unreachable; policy decided from lists and amount band.',
};
