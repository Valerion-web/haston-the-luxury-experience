import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import ts from "typescript";

const source = await readFile(new URL("./checkout-recovery.ts", import.meta.url), "utf8");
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
  assert.deepEqual(
    recovery.decidePaymentRecovery({
      status: "UNRESOLVED",
      checkoutWinner: null,
      orderId: null,
    }),
    { action: "block", reason: "unresolved" },
  );
});

test("confirmed Razorpay payment and COD winner recover their existing order", () => {
  assert.deepEqual(
    recovery.decidePaymentRecovery({
      status: "CAPTURED",
      checkoutWinner: "RAZORPAY",
      orderId: 41,
    }),
    { action: "recover_order", orderId: 41 },
  );
  assert.deepEqual(
    recovery.decidePaymentRecovery({
      status: "COD_WON",
      checkoutWinner: "COD",
      orderId: 42,
    }),
    { action: "recover_order", orderId: 42 },
  );
});

test("unresolved and manual-review statuses block payment method changes", () => {
  for (const status of ["UNRESOLVED", "MANUAL_REVIEW"]) {
    assert.equal(
      recovery.canSwitchPaymentMethod(
        {
          status,
          checkoutWinner: null,
          orderId: null,
        },
        "cod",
        true,
      ).allowed,
      false,
    );
  }
});

test("allows switching on unresolved status without local attempts but blocks review states", () => {
  assert.deepEqual(
    recovery.canSwitchPaymentMethod(
      { status: "UNRESOLVED", checkoutWinner: null, orderId: null },
      "cod",
      false,
    ),
    { allowed: true },
  );
  for (const [status, reason] of [
    ["MANUAL_REVIEW", "manual_review"],
    ["REFUNDED", "refunded"],
  ]) {
    assert.deepEqual(
      recovery.canSwitchPaymentMethod(
        { status, checkoutWinner: null, orderId: null },
        "cod",
        false,
      ),
      { allowed: false, reason },
    );
  }
});

test("permits backend arbitration when switching methods with an open attempt", () => {
  const status = { status: "CREATED", checkoutWinner: null, orderId: null };
  assert.deepEqual(recovery.canSwitchPaymentMethod(status, "cod", true), { allowed: true });
  assert.deepEqual(recovery.canSwitchPaymentMethod(status, "razorpay", true), { allowed: true });
  assert.deepEqual(recovery.canSwitchPaymentMethod(status, "cod", false), { allowed: true });
});

test("recovers a confirmed order even when local attempt markers are missing", () => {
  assert.deepEqual(
    recovery.canSwitchPaymentMethod(
      { status: "AUTHORIZED", checkoutWinner: "RAZORPAY", orderId: 43 },
      "cod",
      false,
    ),
    { allowed: false, orderId: 43 },
  );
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
      status: "COD_WON",
      checkoutWinner: "COD",
      orderId: 52,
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
