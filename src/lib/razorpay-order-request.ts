export const RAZORPAY_ORDER_ENDPOINT = "/payments/razorpay/v2/order";
export const RAZORPAY_VERIFY_ENDPOINT = "/payments/razorpay/v2/verify";

export type ExpectedCartItem = {
  productId: number;
  variantId: number | null;
  quantity: number;
};

export type RazorpayOrderRequest = {
  idempotencyKey: string;
  paymentAttemptKey: string;
  expectedCart: ExpectedCartItem[];
  shippingAddress: Record<string, string>;
  billingAddress: Record<string, string>;
  couponCode?: string;
};

type CartItemForRazorpay = {
  product?: { backendId?: unknown; id?: unknown } | null;
  variant?: { id?: unknown } | null;
  quantity?: unknown;
};

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

export class InvalidRazorpayCartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidRazorpayCartError";
  }
}

export const mapExpectedCart = (items: readonly CartItemForRazorpay[]): ExpectedCartItem[] => {
  if (items.length === 0) {
    throw new InvalidRazorpayCartError("Your bag is empty. Add items before paying.");
  }

  return items.map((item, index) => {
    const itemNumber = index + 1;
    const productId = item?.product?.backendId;
    if (!isPositiveSafeInteger(productId)) {
      throw new InvalidRazorpayCartError(
        `Cart item ${itemNumber} is missing a valid backend product ID. Refresh your bag and try again.`,
      );
    }

    const variantId = item.variant == null ? null : item.variant.id;
    if (variantId !== null && !isPositiveSafeInteger(variantId)) {
      throw new InvalidRazorpayCartError(
        `Cart item ${itemNumber} has an invalid backend variant ID. Refresh your bag and try again.`,
      );
    }

    const quantity = item.quantity;
    if (!isPositiveSafeInteger(quantity)) {
      throw new InvalidRazorpayCartError(
        `Cart item ${itemNumber} has an invalid quantity. Refresh your bag and try again.`,
      );
    }

    return { productId, variantId, quantity };
  });
};

export const buildRazorpayOrderBody = ({
  idempotencyKey,
  paymentAttemptKey,
  expectedCart,
  shippingAddress,
  billingAddress,
  couponCode,
}: RazorpayOrderRequest): RazorpayOrderRequest => ({
  idempotencyKey,
  paymentAttemptKey,
  expectedCart,
  shippingAddress,
  billingAddress,
  ...(couponCode ? { couponCode } : {}),
});
