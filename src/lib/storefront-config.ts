export type StorefrontConfig = {
  codEnabled: boolean;
};

export type StorefrontConfigQueryState = {
  isFetching: boolean;
  isError: boolean;
};

export type CheckoutPaymentMethod = "razorpay" | "cod";

export const isStorefrontConfig = (value: unknown): value is StorefrontConfig =>
  typeof value === "object" &&
  value !== null &&
  "codEnabled" in value &&
  typeof value.codEnabled === "boolean";

export const isCodAvailable = (config: unknown, state: StorefrontConfigQueryState) =>
  !state.isFetching && !state.isError && isStorefrontConfig(config) && config.codEnabled;

export const paymentMethodAfterStorefrontConfigRefresh = (
  selected: CheckoutPaymentMethod,
  config: unknown,
  state: StorefrontConfigQueryState,
): CheckoutPaymentMethod => {
  if (state.isFetching) return selected;
  if (selected === "cod" && !isCodAvailable(config, state)) return "razorpay";
  return selected;
};

export const submitCodIfAvailable = async <T>(
  refetchConfig: () => Promise<{ data?: unknown; isError: boolean }>,
  submit: () => Promise<T>,
): Promise<{ allowed: false } | { allowed: true; result: T }> => {
  const configResult = await refetchConfig();
  if (
    configResult.isError ||
    !isStorefrontConfig(configResult.data) ||
    configResult.data.codEnabled !== true
  ) {
    return { allowed: false };
  }
  return { allowed: true, result: await submit() };
};
