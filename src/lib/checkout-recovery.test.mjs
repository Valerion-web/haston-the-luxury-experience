import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import ts from "typescript";

const source = await readFile(new URL("./checkout-recovery.ts", import.meta.url), "utf8");
const paymentRouteSource = await readFile(
  new URL("../routes/payment.tsx", import.meta.url),
  "utf8",
);
const checkoutRouteSource = await readFile(
  new URL("../routes/checkout.tsx", import.meta.url),
  "utf8",
);
const { outputText, diagnostics = [] } = ts.transpileModule(source, {
  reportDiagnostics: true,
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
const errors = diagnostics.filter(
  (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
);
assert.equal(
  errors.length,
  0,
  `TypeScript transpilation failed:\n${errors
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))
    .join("\n")}`,
);
const recovery = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

const checkoutInputs = {
  customerId: 7,
  cart: [
    { productId: 11, variantId: 21, quantity: 2 },
    { productId: 12, variantId: null, quantity: 1 },
  ],
  shippingAddress: { line1: "12 Example Road", city: "Example" },
  billingAddress: { line1: "12 Example Road", city: "Example" },
  couponCode: "save10",
};

const statusResponse = (
  status,
  checkoutWinner = null,
  orderId = null,
  retryDisposition = status === "NO_ATTEMPT" || status === "FAILED"
    ? "NEW_ATTEMPT"
    : status === "CREATED"
      ? "SAME_ATTEMPT"
      : "BLOCK",
) => ({ status, checkoutWinner, orderId, retryDisposition });

const recoveryFingerprintA = "a".repeat(64);
const recoveryFingerprintB = "b".repeat(64);
const recoveredCodStatus = statusResponse("COD_WON", "COD", 42);

test("checkout flow recovers the existing order when the saved and current fingerprints match", async () => {
  let created = 0;
  let cleared = 0;
  const result = await recovery.resolveCheckoutRecoveryFlow({
    previousDraft: {
      idempotencyKey: "checkout-original",
      checkoutFingerprint: recoveryFingerprintA,
    },
    currentFingerprint: recoveryFingerprintA,
    hasPreviousAttempt: true,
    queryPaymentStatus: async () => recoveredCodStatus,
    readCurrentFingerprint: async () => recoveryFingerprintA,
    clearPreviousRetryMarker: () => {
      cleared += 1;
      return true;
    },
    createKey: () => {
      created += 1;
      return "checkout-new";
    },
  });

  assert.deepEqual(result, { action: "recover_order", orderId: 42 });
  assert.equal(created, 0);
  assert.equal(cleared, 0);
});

test("AUTHORIZED Razorpay winner with an order ID recovers without creating a checkout key", async () => {
  let created = 0;
  const result = await recovery.resolveCheckoutRecoveryFlow({
    previousDraft: {
      idempotencyKey: "checkout-original",
      checkoutFingerprint: recoveryFingerprintA,
    },
    currentFingerprint: recoveryFingerprintA,
    hasPreviousAttempt: true,
    queryPaymentStatus: async () => statusResponse("AUTHORIZED", "RAZORPAY", 44),
    readCurrentFingerprint: async () => recoveryFingerprintA,
    createKey: () => {
      created += 1;
      return "checkout-new";
    },
  });

  assert.deepEqual(result, { action: "recover_order", orderId: 44 });
  assert.equal(created, 0);
});

test("AUTHORIZED without an order ID blocks without creating a checkout key", async () => {
  let created = 0;
  const result = await recovery.resolveCheckoutRecoveryFlow({
    previousDraft: {
      idempotencyKey: "checkout-original",
      checkoutFingerprint: recoveryFingerprintA,
    },
    currentFingerprint: recoveryFingerprintA,
    hasPreviousAttempt: true,
    queryPaymentStatus: async () => statusResponse("AUTHORIZED", "RAZORPAY"),
    readCurrentFingerprint: async () => recoveryFingerprintA,
    createKey: () => {
      created += 1;
      return "checkout-new";
    },
  });

  assert.equal(result.action, "block");
  assert.equal(created, 0);
});

test("AUTHORIZED with COD as the winner blocks without creating a checkout key", async () => {
  let created = 0;
  const result = await recovery.resolveCheckoutRecoveryFlow({
    previousDraft: {
      idempotencyKey: "checkout-original",
      checkoutFingerprint: recoveryFingerprintA,
    },
    currentFingerprint: recoveryFingerprintA,
    hasPreviousAttempt: true,
    queryPaymentStatus: async () => statusResponse("AUTHORIZED", "COD", 44),
    readCurrentFingerprint: async () => recoveryFingerprintA,
    createKey: () => {
      created += 1;
      return "checkout-new";
    },
  });

  assert.equal(result.action, "block");
  assert.equal(created, 0);
});

test("checkout flow does not use a recovered order for different checkout inputs", async () => {
  const result = await recovery.resolveCheckoutRecoveryFlow({
    previousDraft: {
      idempotencyKey: "checkout-original",
      checkoutFingerprint: recoveryFingerprintA,
    },
    currentFingerprint: recoveryFingerprintB,
    hasPreviousAttempt: true,
    queryPaymentStatus: async () => recoveredCodStatus,
    readCurrentFingerprint: async () => recoveryFingerprintB,
    clearPreviousRetryMarker: () => true,
    createKey: () => "checkout-fresh",
  });

  assert.equal(result.action, "continue");
  assert.equal(result.recoveredOrderId, 42);
  assert.notEqual(result.identity.idempotencyKey, "checkout-original");
  assert.equal(result.identity.checkoutFingerprint, recoveryFingerprintB);
});

test("changed confirmed checkout clears only its matching retry marker before making a new identity", async () => {
  const sequence = [];
  const result = await recovery.resolveCheckoutRecoveryFlow({
    previousDraft: {
      idempotencyKey: "checkout-original",
      checkoutFingerprint: recoveryFingerprintA,
    },
    currentFingerprint: recoveryFingerprintB,
    hasPreviousAttempt: true,
    queryPaymentStatus: async () => recoveredCodStatus,
    readCurrentFingerprint: async () => recoveryFingerprintB,
    clearPreviousRetryMarker: () => {
      sequence.push("marker");
      return true;
    },
    createKey: () => {
      sequence.push("identity");
      return "checkout-fresh";
    },
  });

  assert.equal(result.action, "continue");
  assert.equal(result.identity.idempotencyKey, "checkout-fresh");
  assert.equal(result.identity.reused, false);
  assert.deepEqual(sequence, ["marker", "identity"]);
});

test("checkout flow blocks a recovered order when the saved fingerprint is missing", async () => {
  let created = 0;
  const result = await recovery.resolveCheckoutRecoveryFlow({
    previousDraft: { idempotencyKey: "checkout-legacy" },
    currentFingerprint: recoveryFingerprintA,
    hasPreviousAttempt: true,
    queryPaymentStatus: async () => recoveredCodStatus,
    readCurrentFingerprint: async () => recoveryFingerprintA,
    clearPreviousRetryMarker: () => true,
    createKey: () => {
      created += 1;
      return "checkout-new";
    },
  });

  assert.deepEqual(result, {
    action: "block",
    reason: "untrusted_previous_fingerprint",
    previousDecision: { action: "recover_order", orderId: 42 },
    recoveredOrderId: 42,
  });
  assert.equal(created, 0);
});

test("checkout flow rejects a fingerprint that changes while status is pending", async () => {
  let currentFingerprint = recoveryFingerprintA;
  let created = 0;
  let resolveStatus;
  const statusPromise = new Promise((resolve) => {
    resolveStatus = resolve;
  });
  const resultPromise = recovery.resolveCheckoutRecoveryFlow({
    previousDraft: {
      idempotencyKey: "checkout-original",
      checkoutFingerprint: recoveryFingerprintA,
    },
    currentFingerprint: recoveryFingerprintA,
    hasPreviousAttempt: true,
    queryPaymentStatus: () => statusPromise,
    readCurrentFingerprint: async () => currentFingerprint,
    clearPreviousRetryMarker: () => true,
    createKey: () => {
      created += 1;
      return "checkout-new";
    },
  });

  currentFingerprint = recoveryFingerprintB;
  resolveStatus(recoveredCodStatus);
  const result = await resultPromise;

  assert.equal(result.action, "block");
  assert.equal(result.reason, "changed_during_status");
  assert.equal(result.recoveredOrderId, 42);
  assert.equal(created, 0);
});

test("checkout route uses the asynchronous recovery flow and exposes recovered orders", () => {
  assert.match(checkoutRouteSource, /resolveCheckoutRecoveryFlow\(/);
  assert.match(checkoutRouteSource, /readCurrentFingerprint:\s*async\s*\(\)\s*=>/);
  assert.match(checkoutRouteSource, /if \(recoveryFlow\.action === "block"\)/);
  assert.match(checkoutRouteSource, /if \(recoveryFlow\.action === "recover_order"\)/);
  assert.match(checkoutRouteSource, /View the previously confirmed order/);
});

test("reuses checkout identity for matching checkout inputs", async () => {
  const fingerprint = await recovery.fingerprintCheckoutInputs(checkoutInputs, webcrypto);
  let created = 0;
  const existing = { idempotencyKey: "checkout-original", checkoutFingerprint: fingerprint };
  const identity = recovery.resolveCheckoutIdentity(existing, fingerprint, () => {
    created += 1;
    return "checkout-new";
  });
  assert.equal(identity.idempotencyKey, "checkout-original");
  assert.equal(identity.reused, true);
  assert.equal(created, 0);
});

test("changes checkout identity when cart, customer, address, or coupon changes", async () => {
  const fingerprint = await recovery.fingerprintCheckoutInputs(checkoutInputs, webcrypto);
  const variants = [
    { ...checkoutInputs, customerId: 8 },
    { ...checkoutInputs, cart: [{ ...checkoutInputs.cart[0], quantity: 3 }] },
    {
      ...checkoutInputs,
      shippingAddress: { ...checkoutInputs.shippingAddress, line1: "99 Other Road" },
    },
    { ...checkoutInputs, billingAddress: { ...checkoutInputs.billingAddress, city: "Other City" } },
    { ...checkoutInputs, couponCode: "save20" },
  ];
  for (const [index, input] of variants.entries()) {
    const changedFingerprint = await recovery.fingerprintCheckoutInputs(input, webcrypto);
    const identity = recovery.resolveCheckoutIdentity(
      { idempotencyKey: "checkout-original", checkoutFingerprint: fingerprint },
      changedFingerprint,
      () => `checkout-new-${index}`,
    );
    assert.equal(identity.reused, false);
    assert.equal(identity.idempotencyKey, `checkout-new-${index}`);
    assert.equal(identity.checkoutFingerprint, changedFingerprint);
  }
});

test("persists only a SHA-256 digest rather than address or customer details", async () => {
  const fingerprint = await recovery.fingerprintCheckoutInputs(checkoutInputs, webcrypto);
  assert.match(fingerprint, /^[a-f0-9]{64}$/);
  assert.equal(fingerprint.includes("Example"), false);
  assert.notEqual(fingerprint, JSON.stringify(checkoutInputs));
});

test("uncertain payment blocks a duplicate attempt", () => {
  assert.deepEqual(recovery.decidePaymentRecovery(statusResponse("UNRESOLVED")), {
    action: "block",
    reason: "unresolved",
  });
});

test("confirmed Razorpay payment and COD winner recover their existing order", () => {
  assert.deepEqual(recovery.decidePaymentRecovery(statusResponse("CAPTURED", "RAZORPAY", 41)), {
    action: "recover_order",
    orderId: 41,
  });
  assert.deepEqual(recovery.decidePaymentRecovery(statusResponse("COD_WON", "COD", 42)), {
    action: "recover_order",
    orderId: 42,
  });
});

test("COD remains selectable for unresolved and unavailable recovery states", () => {
  for (const response of [
    null,
    statusResponse("CREATED"),
    statusResponse("UNRESOLVED"),
    statusResponse("MANUAL_REVIEW"),
    statusResponse("REFUNDED"),
    statusResponse("UNKNOWN_STATUS"),
  ]) {
    assert.deepEqual(recovery.canSwitchPaymentMethod(response, "cod", false), {
      allowed: true,
    });
  }
  assert.deepEqual(
    recovery.canSwitchPaymentMethod(statusResponse("COD_WON", "COD", 42), "cod", true),
    { allowed: false, orderId: 42 },
  );
});

test("NO_ATTEMPT and confirmed FAILED are classified as new-attempt dispositions", () => {
  for (const response of [statusResponse("NO_ATTEMPT"), statusResponse("FAILED")]) {
    assert.deepEqual(recovery.decidePaymentRecovery(response), { action: "retry_new_attempt" });
    assert.deepEqual(recovery.canSwitchPaymentMethod(response, "cod", false), { allowed: true });
  }
});

test("Razorpay submissions without browser markers still require backend NO_ATTEMPT", () => {
  assert.deepEqual(
    recovery.authorizePaymentSubmission(statusResponse("NO_ATTEMPT"), "razorpay", false),
    { action: "retry_new_attempt" },
  );
  for (const response of [
    statusResponse("CREATED"),
    statusResponse("UNRESOLVED"),
    statusResponse("FAILED"),
    null,
  ]) {
    assert.deepEqual(
      recovery.authorizePaymentSubmission(response, "razorpay", false).action,
      "block",
      `Razorpay must block ${response?.status ?? "a missing response"}`,
    );
  }
});

test("COD submission delegates CREATED, unresolved, unknown, and missing recovery to backend preflight", async () => {
  const responses = [
    statusResponse("CREATED"),
    statusResponse("UNRESOLVED"),
    statusResponse("UNKNOWN_STATUS"),
  ];
  for (const response of responses) {
    let backendRequests = 0;
    const result = await recovery.runCodSubmissionPreflight({
      readStatus: async () => response,
      onConfirmedOrder: async () => assert.fail("an unresolved response is not a confirmed winner"),
      onRetryableStatus: async () => true,
      submit: async (recoveryResponse) => {
        backendRequests += 1;
        return { recoveryResponse };
      },
    });
    assert.equal(result.action, "submitted");
    assert.equal(backendRequests, 1);
  }

  let recoveryErrors = 0;
  let backendRequests = 0;
  const missingRecovery = await recovery.runCodSubmissionPreflight({
    readStatus: async () => {
      throw new Error("browser status unavailable");
    },
    onRecoveryError: () => {
      recoveryErrors += 1;
    },
    onConfirmedOrder: async () => assert.fail("missing status cannot confirm an order"),
    onRetryableStatus: async () => true,
    submit: async (recoveryResponse) => {
      backendRequests += 1;
      return { recoveryResponse };
    },
  });
  assert.equal(missingRecovery.action, "submitted");
  assert.equal(missingRecovery.response, null);
  assert.equal(recoveryErrors, 1);
  assert.equal(backendRequests, 1);
});

test("COD submission processes terminal attempts and recovers a confirmed winner without a duplicate request", async () => {
  let retryableAttempts = 0;
  let backendRequests = 0;
  const failed = await recovery.runCodSubmissionPreflight({
    readStatus: async () => statusResponse("FAILED"),
    onConfirmedOrder: async () => assert.fail("FAILED is not a confirmed winner"),
    onRetryableStatus: async () => {
      retryableAttempts += 1;
      return true;
    },
    submit: async () => {
      backendRequests += 1;
      return "created";
    },
  });
  assert.equal(failed.action, "submitted");
  assert.equal(retryableAttempts, 1);
  assert.equal(backendRequests, 1);

  for (const [status, winner] of [
    ["COD_WON", "COD"],
    ["AUTHORIZED", "RAZORPAY"],
    ["CAPTURED", "RAZORPAY"],
  ]) {
    let recoveredOrderId = null;
    const outcome = await recovery.runCodSubmissionPreflight({
      readStatus: async () => statusResponse(status, winner, 85),
      onConfirmedOrder: async (_response, orderId) => {
        recoveredOrderId = orderId;
      },
      onRetryableStatus: async () => assert.fail("confirmed winners are not retryable"),
      submit: async () => {
        backendRequests += 1;
        return "must not submit";
      },
    });
    assert.deepEqual(outcome, { action: "recovered", orderId: 85 });
    assert.equal(recoveredOrderId, 85);
  }
  assert.equal(backendRequests, 1);
});

test("markerless COD and Razorpay submissions recover backend winners", () => {
  for (const [status, winner, orderId] of [
    ["COD_WON", "COD", 81],
    ["AUTHORIZED", "RAZORPAY", 82],
    ["CAPTURED", "RAZORPAY", 83],
  ]) {
    assert.deepEqual(
      recovery.authorizePaymentSubmission(statusResponse(status, winner, orderId), "cod", false),
      { action: "recover_order", orderId },
    );
    assert.deepEqual(
      recovery.authorizePaymentSubmission(
        statusResponse(status, winner, orderId),
        "razorpay",
        false,
      ),
      { action: "recover_order", orderId },
    );
  }
});

test("existing Razorpay attempts preserve same-attempt retry behavior", () => {
  assert.deepEqual(
    recovery.authorizePaymentSubmission(statusResponse("CREATED"), "razorpay", true),
    { action: "retry_same_attempt" },
  );
  assert.deepEqual(
    recovery.authorizePaymentSubmission(statusResponse("FAILED"), "razorpay", true),
    { action: "retry_new_attempt" },
  );
});

test("production payment route selects COD immediately and sends unresolved recovery to its COD endpoint", () => {
  const switchStart = paymentRouteSource.indexOf("const switchPaymentMethod");
  const codSubmitStart = paymentRouteSource.indexOf("const submitCodOrder");
  const switchSource = paymentRouteSource.slice(switchStart, codSubmitStart);
  const codSelectionStart = switchSource.indexOf('if (target === "cod")');
  const codSelectionEnd = switchSource.indexOf("setRecoveryChecking(true)");
  const codSelectionSource = switchSource.slice(codSelectionStart, codSelectionEnd);

  assert.match(codSelectionSource, /canSwitchPaymentMethod\(null,\s*target,/);
  assert.match(codSelectionSource, /setSelectedPaymentMethod\(target\)/);
  assert.doesNotMatch(codSelectionSource, /queryPaymentStatus/);
  assert.match(
    switchSource,
    /draft\.paymentMethod === "razorpay" && Boolean\(draft\.paymentAttemptKey\)/,
    "same-attempt Razorpay selection must require the saved attempt identity",
  );
  assert.ok(
    switchSource.indexOf("setSelectedPaymentMethod(target)") <
      switchSource.indexOf("setRecoveryChecking(true)"),
    "COD selection must not wait for Razorpay recovery lookup",
  );

  const codSubmit = paymentRouteSource.slice(
    codSubmitStart,
    paymentRouteSource.indexOf("const submitting"),
  );
  assert.match(codSubmit, /runCodSubmissionPreflight\(/);
  assert.match(
    codSubmit,
    /if \(codActionLocked\.current \|\| !draft \|\| !recoveryReady \|\| recoveryChecking\) return/,
  );
  assert.doesNotMatch(codSubmit, /recoveryBlocked\) return/);
  assert.match(
    codSubmit,
    /readStatus:\s*\(\)\s*=>\s*queryPaymentStatus\(\s*requestDraft,\s*useLegacyCodKey,\s*codIdempotencyKey/,
  );
  assert.match(codSubmit, /hastonApi\.createCodOrder\(/);
  assert.match(codSubmit, /idempotencyKey:\s*codIdempotencyKey/);

  const razorpaySubmitStart = paymentRouteSource.indexOf("const submit = async");
  const razorpaySubmitEnd = paymentRouteSource.indexOf(
    "const Razorpay = await loadRazorpayCheckout()",
  );
  const razorpaySubmit = paymentRouteSource.slice(razorpaySubmitStart, razorpaySubmitEnd);
  assert.match(
    razorpaySubmit,
    /authorizePaymentSubmission\(status,\s*"razorpay",\s*started\)/,
    "Razorpay retry authorization must remain in the production submit path",
  );

  assert.match(checkoutRouteSource, /idempotencyKey:\s*identity\.idempotencyKey/);
  assert.match(checkoutRouteSource, /window\.location\.assign\("\/payment"\)/);
});

test("Razorpay Exit releases the UI lock without changing the saved payment attempt", () => {
  const submitStart = paymentRouteSource.indexOf("const submit = async");
  const dismissStart = paymentRouteSource.indexOf("ondismiss: () =>", submitStart);
  const dismissEnd = paymentRouteSource.indexOf("theme:", dismissStart);
  const dismissSource = paymentRouteSource.slice(dismissStart, dismissEnd);

  assert.match(dismissSource, /setPaymentState\("failed"\)/);
  assert.match(dismissSource, /releasePaymentAction\(\)/);
  assert.doesNotMatch(
    dismissSource,
    /saveCheckoutDraft|clearMatchingPaymentAttempt|razorpayVerify|createCodOrder/,
    "dismissal must not alter a persisted attempt or mark it failed at the backend",
  );
});

test("manual-review and refunded statuses allow COD selection but block starting another Razorpay attempt", () => {
  for (const [status, reason] of [
    ["MANUAL_REVIEW", "manual_review"],
    ["REFUNDED", "refunded"],
  ]) {
    assert.deepEqual(recovery.canSwitchPaymentMethod(statusResponse(status), "cod", false), {
      allowed: true,
    });
    assert.deepEqual(recovery.canSwitchPaymentMethod(statusResponse(status), "razorpay", false), {
      allowed: false,
      reason,
    });
  }
});

test("SAME_ATTEMPT permits COD selection and resuming only the existing Razorpay attempt", () => {
  const status = statusResponse("CREATED");
  assert.deepEqual(recovery.decidePaymentRecovery(status), { action: "retry_same_attempt" });
  assert.deepEqual(recovery.canSwitchPaymentMethod(status, "cod", true), { allowed: true });
  assert.deepEqual(recovery.canSwitchPaymentMethod(status, "razorpay", true), { allowed: true });
  assert.deepEqual(recovery.canSwitchPaymentMethod(status, "razorpay", false), {
    allowed: false,
    reason: "unresolved",
  });
});

test("recovers a confirmed order even when local attempt markers are missing", () => {
  assert.deepEqual(
    recovery.canSwitchPaymentMethod(statusResponse("AUTHORIZED", "RAZORPAY", 43), "cod", false),
    { allowed: false, orderId: 43 },
  );
});

test("COD, authorized, and captured winners recover the existing order and block switching", () => {
  for (const [status, winner] of [
    ["COD_WON", "COD"],
    ["AUTHORIZED", "RAZORPAY"],
    ["CAPTURED", "RAZORPAY"],
  ]) {
    const response = statusResponse(status, winner, 71);
    assert.deepEqual(recovery.decidePaymentRecovery(response), {
      action: "recover_order",
      orderId: 71,
    });
    assert.deepEqual(recovery.canSwitchPaymentMethod(response, "cod", false), {
      allowed: false,
      orderId: 71,
    });
  }
});

test("missing, malformed, unknown, and contradictory status responses fail closed", () => {
  const malformedResponses = [
    null,
    {},
    { status: "UNRESOLVED", checkoutWinner: null, orderId: null },
    statusResponse("UNRESOLVED", null, null, "NEW_ATTEMPT"),
    statusResponse("NO_ATTEMPT", null, null, "BLOCK"),
    statusResponse("FAILED", null, null, "SAME_ATTEMPT"),
    statusResponse("CREATED", null, null, "NEW_ATTEMPT"),
    statusResponse("CAPTURED", "COD", 71),
    statusResponse("COD_WON", "COD", null),
    statusResponse("UNKNOWN_STATUS"),
  ];
  for (const response of malformedResponses) {
    assert.deepEqual(recovery.decidePaymentRecovery(response), {
      action: "block",
      reason: "invalid",
    });
    assert.deepEqual(recovery.canSwitchPaymentMethod(response, "cod", false), { allowed: true });
  }
});

test("clears only a matching failed attempt and preserves newer or unrelated attempts", () => {
  const key = "haston_checkout_draft";
  const values = new Map();
  const storage = {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, value) => values.set(name, value),
    removeItem: (name) => values.delete(name),
  };
  const draft = {
    idempotencyKey: "checkout-1",
    checkoutFingerprint: "fingerprint-1",
    paymentAttemptKey: "attempt-1",
    paymentId: 5,
    razorpayRequestStarted: true,
    codRequestStarted: true,
    shippingAddress: { city: "Example" },
  };
  values.set(key, JSON.stringify(draft));

  assert.equal(
    recovery.clearMatchingPaymentAttempt(storage, key, "checkout-1", "attempt-new"),
    false,
  );
  assert.equal(
    recovery.clearMatchingPaymentAttempt(storage, key, "checkout-other", "attempt-1"),
    false,
  );
  assert.equal(recovery.clearMatchingPaymentAttempt(storage, key, "checkout-1", "attempt-1"), true);
  const cleared = JSON.parse(values.get(key));
  assert.equal(cleared.paymentAttemptKey, undefined);
  assert.equal(cleared.paymentId, undefined);
  assert.equal(cleared.razorpayRequestStarted, undefined);
  assert.equal(cleared.codRequestStarted, undefined);
  assert.deepEqual(cleared.shippingAddress, { city: "Example" });
});

test("new uncertain COD retry reloads with the shared unprefixed checkout identity", () => {
  const marker = recovery.createSharedCodRetryMarker("attempt-2");
  assert.equal(recovery.isLegacyCodRetryMarker(marker), false);
  assert.equal(recovery.codPaymentIdempotencyKey("checkout-2", marker), "checkout-2");
});

test("legacy COD retry retains its historical prefixed identity", () => {
  assert.equal(recovery.isLegacyCodRetryMarker("true"), true);
  assert.equal(recovery.codPaymentIdempotencyKey("checkout-legacy", "true"), "cod_checkout-legacy");
});

test("legacy COD FAILED retry preserves the authorized key after its attempt marker is cleared", () => {
  const legacyMode = true;
  const paymentAttemptKey = "attempt-legacy";
  const authorizedKey = recovery.codCheckoutIdempotencyKey(
    "checkout-legacy",
    legacyMode,
    paymentAttemptKey,
  );
  const storage = new Map([
    ["draft", JSON.stringify({ idempotencyKey: "checkout-legacy", paymentAttemptKey })],
  ]);
  const storageAdapter = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  const failedResponse = statusResponse("FAILED");
  assert.deepEqual(recovery.authorizePaymentSubmission(failedResponse, "cod", true), {
    action: "retry_new_attempt",
  });
  assert.equal(
    recovery.clearMatchingPaymentAttempt(
      storageAdapter,
      "draft",
      "checkout-legacy",
      paymentAttemptKey,
    ),
    true,
  );
  const updatedDraft = JSON.parse(storage.get("draft"));
  assert.equal(updatedDraft.paymentAttemptKey, undefined);
  assert.equal(authorizedKey, "checkout-legacy");
  assert.notEqual(
    recovery.codCheckoutIdempotencyKey(
      "checkout-legacy",
      legacyMode,
      updatedDraft.paymentAttemptKey,
    ),
    authorizedKey,
  );

  const codSubmit = paymentRouteSource.slice(
    paymentRouteSource.indexOf("const submitCodOrder"),
    paymentRouteSource.indexOf("const submitting"),
  );
  assert.match(codSubmit, /const codIdempotencyKey = codCheckoutIdempotencyKey\(/);
  assert.match(
    codSubmit,
    /queryPaymentStatus\(\s*requestDraft,\s*useLegacyCodKey,\s*codIdempotencyKey,?\s*\)/,
  );
  assert.match(codSubmit, /idempotencyKey:\s*codIdempotencyKey/);
  assert.equal((codSubmit.match(/codCheckoutIdempotencyKey\(/g) ?? []).length, 1);
});

test("new COD retry markers never activate legacy mode", () => {
  for (const marker of [
    recovery.createSharedCodRetryMarker("attempt-a"),
    recovery.createSharedCodRetryMarker("attempt-b"),
  ]) {
    assert.equal(recovery.isLegacyCodRetryMarker(marker), false);
  }
});

test("confirmed COD recovery navigates to its existing order confirmation", () => {
  assert.equal(
    recovery.paymentRecoveryOrderUrl({
      ...statusResponse("COD_WON", "COD", 52),
    }),
    "/order-confirmation?orderId=52",
  );
});

test("cleanup does not remove a newer COD retry marker", () => {
  const values = new Map([["haston_cod_retry:checkout-1", "shared:new-attempt"]]);
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    removeItem: (key) => values.delete(key),
  };
  assert.equal(
    recovery.clearMatchingStorageMarker(
      storage,
      "haston_cod_retry:checkout-1",
      "shared:old-attempt",
    ),
    false,
  );
  assert.equal(values.get("haston_cod_retry:checkout-1"), "shared:new-attempt");
  assert.equal(
    recovery.clearMatchingStorageMarker(
      storage,
      "haston_cod_retry:checkout-1",
      "shared:new-attempt",
    ),
    true,
  );
  assert.equal(values.has("haston_cod_retry:checkout-1"), false);
});

test("uses a stable checkout lock key when browser Web Locks are available", async () => {
  const lockNames = [];
  const locks = {
    request: (name, operation) => {
      lockNames.push(name);
      return operation();
    },
  };
  assert.equal(
    await recovery.runWithCheckoutAttemptLock(locks, "checkout-1", async () => "locked"),
    "locked",
  );
  assert.deepEqual(lockNames, ["haston-checkout:checkout-1"]);
});
