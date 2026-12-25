// @ts-check

import type { RazorpayPaymentStatusResponse } from "./haston-api";

type PaymentRecoveryDecision =
  | { action: "recover_order"; orderId: number }
  | { action: "retry_same_attempt" }
  | { action: "retry_new_attempt" }
  | { action: "block"; reason: "unresolved" | "manual_review" | "refunded" | "invalid" };

export type CheckoutFingerprintInput = {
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

type CheckoutDraftIdentity = {
  idempotencyKey?: string;
  checkoutFingerprint?: string;
};

export type CheckoutRecoveryFlowResult =
  | { action: "recover_order"; orderId: number }
  | {
      action: "continue";
      identity: CheckoutIdentity;
      previousDecision: PaymentRecoveryDecision | null;
      recoveredOrderId?: number;
    }
  | {
      action: "block";
      reason:
        | "invalid_fingerprint"
        | "changed_during_status"
        | "untrusted_previous_fingerprint"
        | "same_attempt_fingerprint_mismatch"
        | "payment_blocked"
        | "retry_marker_changed";
      previousDecision?: PaymentRecoveryDecision;
      recoveredOrderId?: number;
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

const isValidCheckoutFingerprint = (fingerprint: unknown): fingerprint is string =>
  typeof fingerprint === "string" && /^[a-f0-9]{64}$/.test(fingerprint);

export async function resolveCheckoutRecoveryFlow({
  previousDraft,
  currentFingerprint,
  hasPreviousAttempt,
  queryPaymentStatus,
  readCurrentFingerprint,
  clearPreviousRetryMarker,
  createKey,
}: {
  previousDraft: CheckoutDraftIdentity | null;
  currentFingerprint: string;
  hasPreviousAttempt: boolean;
  queryPaymentStatus?: () => Promise<unknown>;
  readCurrentFingerprint?: () => Promise<string>;
  clearPreviousRetryMarker?: () => boolean;
  createKey: () => string;
}): Promise<CheckoutRecoveryFlowResult> {
  if (!isValidCheckoutFingerprint(currentFingerprint)) {
    return { action: "block", reason: "invalid_fingerprint" };
  }

  let previousDecision: PaymentRecoveryDecision | null = null;
  if (hasPreviousAttempt) {
    if (!previousDraft?.idempotencyKey || !queryPaymentStatus || !readCurrentFingerprint) {
      return { action: "block", reason: "invalid_fingerprint" };
    }

    previousDecision = decidePaymentRecovery(await queryPaymentStatus());
    const recoveredOrderId =
      previousDecision.action === "recover_order" ? previousDecision.orderId : undefined;
    const latestFingerprint = await readCurrentFingerprint();
    if (
      !isValidCheckoutFingerprint(latestFingerprint) ||
      latestFingerprint !== currentFingerprint
    ) {
      return {
        action: "block",
        reason: "changed_during_status",
        previousDecision,
        ...(recoveredOrderId ? { recoveredOrderId } : {}),
      };
    }

    if (previousDecision.action === "block") {
      return { action: "block", reason: "payment_blocked", previousDecision };
    }

    if (previousDecision.action === "recover_order") {
      if (!isValidCheckoutFingerprint(previousDraft.checkoutFingerprint)) {
        return {
          action: "block",
          reason: "untrusted_previous_fingerprint",
          previousDecision,
          recoveredOrderId,
        };
      }

      if (previousDraft.checkoutFingerprint === currentFingerprint) {
        return { action: "recover_order", orderId: previousDecision.orderId };
      }

      if (!clearPreviousRetryMarker || !clearPreviousRetryMarker()) {
        return {
          action: "block",
          reason: "retry_marker_changed",
          previousDecision,
          recoveredOrderId,
        };
      }

      return {
        action: "continue",
        identity: resolveCheckoutIdentity(previousDraft, currentFingerprint, createKey),
        previousDecision,
        recoveredOrderId,
      };
    }

    if (
      previousDecision.action === "retry_same_attempt" &&
      (!isValidCheckoutFingerprint(previousDraft.checkoutFingerprint) ||
        previousDraft.checkoutFingerprint !== currentFingerprint)
    ) {
      return {
        action: "block",
        reason: "same_attempt_fingerprint_mismatch",
        previousDecision,
      };
    }

    if (
      previousDecision.action === "retry_new_attempt" &&
      (!clearPreviousRetryMarker || !clearPreviousRetryMarker())
    ) {
      return {
        action: "block",
        reason: "retry_marker_changed",
        previousDecision,
      };
    }
  }

  return {
    action: "continue",
    identity: resolveCheckoutIdentity(previousDraft, currentFingerprint, createKey),
    previousDecision,
  };
}

export function decidePaymentRecovery(response: unknown): PaymentRecoveryDecision {
  if (!isRecord(response)) return { action: "block", reason: "invalid" };
  const { status, checkoutWinner, orderId, retryDisposition } = response;
  if (
    (checkoutWinner !== null && checkoutWinner !== "COD" && checkoutWinner !== "RAZORPAY") ||
    (orderId !== null &&
      (typeof orderId !== "number" || !Number.isSafeInteger(orderId) || orderId < 1)) ||
    !["BLOCK", "NEW_ATTEMPT", "SAME_ATTEMPT"].includes(String(retryDisposition))
  ) {
    return { action: "block", reason: "invalid" };
  }

  if (status === "UNRESOLVED") {
    return retryDisposition === "BLOCK" && orderId === null
      ? { action: "block", reason: "unresolved" }
      : { action: "block", reason: "invalid" };
  }
  if (status === "NO_ATTEMPT" || status === "FAILED") {
    return checkoutWinner === null && orderId === null && retryDisposition === "NEW_ATTEMPT"
      ? { action: "retry_new_attempt" }
      : { action: "block", reason: "invalid" };
  }
  if (status === "CREATED") {
    return checkoutWinner === null && orderId === null && retryDisposition === "SAME_ATTEMPT"
      ? { action: "retry_same_attempt" }
      : { action: "block", reason: "invalid" };
  }
  if (status === "COD_WON" || status === "AUTHORIZED" || status === "CAPTURED") {
    const expectedWinner = status === "COD_WON" ? "COD" : "RAZORPAY";
    return checkoutWinner === expectedWinner &&
      typeof orderId === "number" &&
      Number.isSafeInteger(orderId) &&
      orderId > 0 &&
      retryDisposition === "BLOCK"
      ? { action: "recover_order", orderId }
      : { action: "block", reason: "invalid" };
  }
  if (status === "MANUAL_REVIEW" || status === "REFUNDED") {
    return retryDisposition === "BLOCK"
      ? {
          action: "block",
          reason: status === "MANUAL_REVIEW" ? "manual_review" : "refunded",
        }
      : { action: "block", reason: "invalid" };
  }
  return { action: "block", reason: "invalid" };
}

export function authorizePaymentSubmission(
  response: unknown,
  paymentMethod: PaymentMethod,
  hasStartedAttempt: boolean,
): PaymentRecoveryDecision {
  const decision = decidePaymentRecovery(response);
  if (decision.action === "recover_order" || decision.action === "block") return decision;
  if (!hasStartedAttempt && (!isRecord(response) || response.status !== "NO_ATTEMPT")) {
    return { action: "block", reason: "invalid" };
  }
  if (paymentMethod === "cod" && decision.action === "retry_same_attempt") {
    return { action: "block", reason: "unresolved" };
  }
  return decision;
}

export async function runCodSubmissionPreflight<T>({
  readStatus,
  onRecoveryError,
  onBackendPreflight,
  onConfirmedOrder,
  onRetryableStatus,
  submit,
}: {
  readStatus: () => Promise<RazorpayPaymentStatusResponse>;
  onRecoveryError?: (error: unknown) => void;
  onBackendPreflight?: (
    response: RazorpayPaymentStatusResponse | null,
    decision: PaymentRecoveryDecision | null,
  ) => void;
  onConfirmedOrder: (response: RazorpayPaymentStatusResponse, orderId: number) => Promise<void>;
  onRetryableStatus: (response: RazorpayPaymentStatusResponse) => Promise<boolean>;
  submit: (
    response: RazorpayPaymentStatusResponse | null,
    decision: PaymentRecoveryDecision | null,
  ) => Promise<T>;
}): Promise<
  | { action: "recovered"; orderId: number }
  | { action: "stopped" }
  | {
      action: "submitted";
      response: RazorpayPaymentStatusResponse | null;
      decision: PaymentRecoveryDecision | null;
      result: T;
    }
> {
  let response: RazorpayPaymentStatusResponse;
  try {
    response = await readStatus();
  } catch (error) {
    onRecoveryError?.(error);
    return {
      action: "submitted",
      response: null,
      decision: null,
      result: await submit(null, null),
    };
  }

  const decision = decidePaymentRecovery(response);
  if (decision.action === "recover_order") {
    await onConfirmedOrder(response, decision.orderId);
    return { action: "recovered", orderId: decision.orderId };
  }
  if (decision.action === "retry_new_attempt" && !(await onRetryableStatus(response))) {
    return { action: "stopped" };
  }
  if (decision.action !== "retry_new_attempt") {
    onBackendPreflight?.(response, decision);
  }

  return {
    action: "submitted",
    response,
    decision,
    result: await submit(response, decision),
  };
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

export function codCheckoutIdempotencyKey(
  idempotencyKey: string,
  useLegacyCodKey: boolean,
  paymentAttemptKey?: string,
): string {
  return codPaymentIdempotencyKey(
    idempotencyKey,
    useLegacyCodKey && !paymentAttemptKey ? "true" : null,
  );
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
  response: RazorpayPaymentStatusResponse | null,
  target: PaymentMethod,
  canResumeRazorpayAttempt: boolean,
): PaymentMethodSwitchResult {
  const decision = response
    ? decidePaymentRecovery(response)
    : { action: "block" as const, reason: "invalid" as const };
  if (decision.action === "recover_order") {
    return { allowed: false, orderId: decision.orderId };
  }
  if (target === "cod") return { allowed: true };
  if (decision.action === "block") {
    return { allowed: false, reason: decision.reason };
  }
  if (decision.action === "retry_new_attempt") return { allowed: true };
  if (decision.action === "retry_same_attempt") {
    return target === "razorpay" && canResumeRazorpayAttempt
      ? { allowed: true }
      : { allowed: false, reason: "unresolved" };
  }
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
