import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRazorpayOrderBody,
  InvalidRazorpayCartError,
  mapExpectedCart,
  RAZORPAY_ORDER_ENDPOINT,
} from "./razorpay-order-request.ts";

test("uses the v2 Razorpay order endpoint", () => {
  assert.equal(RAZORPAY_ORDER_ENDPOINT, "/payments/razorpay/v2/order");
});

test("builds the complete Razorpay request body and maps variants", () => {
  const expectedCart = mapExpectedCart([
    { product: { backendId: 11 }, variant: { id: 21 }, quantity: 2 },
    { product: { backendId: 12 }, quantity: 1 },
  ]);
  const body = buildRazorpayOrderBody({
    idempotencyKey: "checkout-key",
    paymentAttemptKey: "payment-attempt-key",
    expectedCart,
    shippingAddress: { city: "Example" },
    billingAddress: { city: "Example" },
    couponCode: "SAVE",
  });

  assert.deepEqual(body, {
    idempotencyKey: "checkout-key",
    paymentAttemptKey: "payment-attempt-key",
    expectedCart: [
      { productId: 11, variantId: 21, quantity: 2 },
      { productId: 12, variantId: null, quantity: 1 },
    ],
    shippingAddress: { city: "Example" },
    billingAddress: { city: "Example" },
    couponCode: "SAVE",
  });
});

test("omits an absent coupon code", () => {
  const body = buildRazorpayOrderBody({
    idempotencyKey: "checkout-key",
    paymentAttemptKey: "payment-attempt-key",
    expectedCart: [{ productId: 11, variantId: null, quantity: 1 }],
    shippingAddress: {},
    billingAddress: {},
  });

  assert.equal(Object.hasOwn(body, "couponCode"), false);
});

test("rejects empty carts and missing or invalid backend product IDs", () => {
  assert.throws(() => mapExpectedCart([]), InvalidRazorpayCartError);
  assert.throws(
    () =>
      mapExpectedCart([
        { product: { backendId: undefined, id: "display-product-id" }, quantity: 1 },
      ]),
    /backend product ID/,
  );
  assert.throws(
    () => mapExpectedCart([{ product: { backendId: 0 }, quantity: 1 }]),
    /backend product ID/,
  );
});

test("rejects invalid variant IDs and quantities", () => {
  assert.throws(
    () => mapExpectedCart([{ product: { backendId: 11 }, variant: { id: 0 }, quantity: 1 }]),
    /backend variant ID/,
  );
  assert.throws(
    () => mapExpectedCart([{ product: { backendId: 11 }, quantity: 0 }]),
    /invalid quantity/,
  );
});
