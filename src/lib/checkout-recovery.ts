// @ts-check

import type { RazorpayPaymentStatusResponse } from "./haston-api";

type PaymentRecoveryDecision =
  | { action: "recover_order"; orderId: number }
  | { action: "retry_same_attempt" }
  | { action: "retry_new_attempt" }
  | { action: "block"; reason: "unresolved" | "manual_review" | "refunded" | "invalid" };

type CheckoutFingerprintInput = {
  customerId: number | string;
  cart: Array<{
    productId: number | string;
    variantId: number | string | null;
    quantity: number;
  }>;
  shippingAddress: Record<string, string>;
  billingAddress: Record<string, string>;
  couponCode?: string | null;
};

type CheckoutIdentity = {
  idempotencyKey: string;
  checkoutFingerprint: string;
  reused: boolean;
};

type PaymentMethod = "razorpay" | "cod";

type PaymentMethodSwitchResult =
  | { allowed: true }
  | { allowed: false; orderId: number }
  | {
      allowed: false;
      reason: "unresolved" | "manual_review" | "refunded" | "invalid";
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function fingerprintCheckoutInputs(
  input: CheckoutFingerprintInput,
  cryptoProvider: Crypto = globalThis.crypto,
): Promise<string> {
  if (!cryptoProvider?.subtle) throw new Error("Secure checkout identity is unavailable.");
  const canonical = JSON.stringify({
    customerId: input.customerId,
    cart: [...input.cart]
      .map((item) => ({
        productId: item.productId,
        variantId: item.variantId,
        quantity: item.quantity,
      }))
      .sort((left, right) =>
        `${left.productId}:${left.variantId ?? ""}`.localeCompare(
          `${right.productId}:${right.variantId ?? ""}`,
        ),
      ),
    shippingAddress: input.shippingAddress,
    billingAddress: input.billingAddress,
    couponCode: input.couponCode?.trim().toUpperCase() || null,
  });
  const digest = await cryptoProvider.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function resolveCheckoutIdentity(
  existing: { idempotencyKey?: string; checkoutFingerprint?: string } | null,
  fingerprint: string,
  createKey: () => string,
): CheckoutIdentity {
  if (
    existing?.checkoutFingerprint === fingerprint &&
    typeof existing.idempotencyKey === "string" &&
    existing.idempotencyKey.trim().length > 0
  ) {
    return {
      idempotencyKey: existing.idempotencyKey,
      checkoutFingerprint: fingerprint,
      reused: true,
    };
  }
  const idempotencyKey = createKey();
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(idempotencyKey)) {
    throw new Error("A valid checkout identity could not be generated.");
  }
  return { idempotencyKey, checkoutFingerprint: fingerprint, reused: false };
}

export function decidePaymentRecovery(
  response: RazorpayPaymentStatusResponse,
): PaymentRecoveryDecision {
  const status = response?.status;
  const orderId = response?.orderId;
  if (
    (status === "AUTHORIZED" || status === "CAPTURED" || status === "COD_WON") &&
    typeof orderId === "number" &&
    Number.isSafeInteger(orderId) &&
    orderId > 0
  ) {
    return { action: "recover_order", orderId };
  }
  if (status === "MANUAL_REVIEW") return { action: "block", reason: "manual_review" };
  if (status === "REFUNDED") return { action: "block", reason: "refunded" };
  if (status === "UNRESOLVED") return { action: "block", reason: "unresolved" };
  if (status === "CREATED") return { action: "retry_same_attempt" };
  if (status === "FAILED") return { action: "retry_new_attempt" };
  return { action: "block", reason: "invalid" };
}

export function isLegacyCodRetryMarker(marker: string | null | undefined): boolean {
  return marker === "true";
}

export function createSharedCodRetryMarker(attemptKey: string): string {
  return `shared:${attemptKey}`;
}

export function codPaymentIdempotencyKey(
  idempotencyKey: string,
  retryMarker: string | null | undefined,
): string {
  return isLegacyCodRetryMarker(retryMarker) ? `cod_${idempotencyKey}` : idempotencyKey;
}

export function paymentRecoveryOrderUrl(response: RazorpayPaymentStatusResponse): string | null {
  const decision = decidePaymentRecovery(response);
  return decision.action === "recover_order"
    ? `/order-confirmation?orderId=${decision.orderId}`
    : null;
}

export function clearMatchingStorageMarker(
  storage: Pick<Storage, "getItem" | "removeItem">,
  storageKey: string,
  expectedValue: string | null | undefined,
): boolean {
  if (!expectedValue) return false;
  try {
    const currentValue = storage.getItem(storageKey);
    if (typeof currentValue !== "string" || currentValue !== expectedValue) return false;
    storage.removeItem(storageKey);
    return storage.getItem(storageKey) === null;
  } catch {
    return false;
  }
}

export function canSwitchPaymentMethod(
  response: RazorpayPaymentStatusResponse,
  target: PaymentMethod,
  hasStartedAttempt: boolean,
): PaymentMethodSwitchResult {
  const decision = decidePaymentRecovery(response);
  if (decision.action === "recover_order") {
    return { allowed: false, orderId: decision.orderId };
  }
  if (decision.action === "block" && (decision.reason !== "unresolved" || hasStartedAttempt)) {
    return { allowed: false, reason: decision.reason };
  }
  if (!hasStartedAttempt) return { allowed: true };
  if (decision.action === "retry_new_attempt") return { allowed: true };
  if (decision.action === "retry_same_attempt") return { allowed: true };
  return { allowed: false, reason: "unresolved" };
}

export function clearMatchingPaymentAttempt(
  storage: Pick<Storage, "getItem" | "setItem">,
  storageKey: string,
  expectedIdentity: string,
  expectedAttemptKey: string,
): boolean {
  let raw: string | null;
  try {
    raw = storage.getItem(storageKey);
  } catch {
    return false;
  }
  if (typeof raw !== "string" || !raw) return false;

  let parsedDraft: unknown;
  try {
    parsedDraft = JSON.parse(raw);
  } catch {
    return false;
  }
  if (!isRecord(parsedDraft)) return false;

  const draft = parsedDraft;
  if (draft.idempotencyKey !== expectedIdentity || draft.paymentAttemptKey !== expectedAttemptKey) {
    return false;
  }
  const next = { ...draft };
  for (const key of [
    "paymentAttemptKey",
    "paymentCartFingerprint",
    "paymentId",
    "razorpayOrderId",
    "razorpayRequestStarted",
    "codRequestStarted",
    "paymentRecoveryState",
  ]) {
    delete next[key];
  }
  try {
    storage.setItem(storageKey, JSON.stringify(next));
    const written = storage.getItem(storageKey);
    if (typeof written !== "string" || !written) return false;
    const parsedVerified: unknown = JSON.parse(written);
    if (!isRecord(parsedVerified)) return false;
    const verified = parsedVerified;
    return verified.idempotencyKey === expectedIdentity && !verified.paymentAttemptKey;
  } catch {
    return false;
  }
}

export function runWithCheckoutAttemptLock<T>(
  locks: Pick<LockManager, "request"> | undefined,
  checkoutIdentity: string,
  operation: () => Promise<T>,
): Promise<T> {
  if (typeof locks?.request === "function") {
    return locks
      .request<Promise<T>>(`haston-checkout:${checkoutIdentity}`, operation)
      .then((result) => result);
  }
  return operation();
}
