import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { inr } from "@/lib/haston-data";
import { LuxeButton } from "@/components/ui-haston/LuxeButton";
import {
  createCheckoutIdempotencyKey,
  readCheckoutDraft,
  saveCheckoutDraft,
} from "@/lib/mock-commerce";
import { useHastonCart } from "@/hooks/use-haston-cart";
import { clearCustomerSession, useCustomerSession } from "@/hooks/use-customer-session";
import { ApiError } from "@/lib/api-client";
import { hastonApi } from "@/lib/haston-api";
import { useQuery } from "@tanstack/react-query";
import { CouponSuggestions } from "@/components/checkout/CouponSuggestions";
import { consumeCheckoutCouponSuggestion } from "@/lib/mock-commerce";
import {
  buildCheckoutAddressSnapshot,
  buildSavedAddressInput,
  CheckoutDefaultAddressConflictError,
  fillUntouchedCheckoutAddressFields,
  mapSavedAddressToCheckout,
  restoreCheckoutAddressDraft,
  saveCheckoutAddressAsDefault,
  type CheckoutAddressDetails,
} from "@/lib/checkout-address";
import {
  clearMatchingStorageMarker,
  fingerprintCheckoutInputs,
  resolveCheckoutRecoveryFlow,
  type CheckoutFingerprintInput,
} from "@/lib/checkout-recovery";

export const Route = createFileRoute("/checkout")({
  head: () => ({
    meta: [
      { title: "Checkout — HASTON" },
      { name: "description", content: "Secure checkout at HASTON." },
    ],
  }),
  component: Checkout,
});

function Checkout() {
  const { user: session, isLoading: sessionLoading } = useCustomerSession();
  const navigate = useNavigate();
  const { items: cartItems, isLoading, error } = useHastonCart();
  const [details, setDetails] = useState(() => {
    const draft = readCheckoutDraft();
    return restoreCheckoutAddressDraft(
      draft?.shippingAddress ?? draft?.billingAddress,
      draft?.shippingAddress?.email ?? draft?.billingAddress?.email ?? session?.email ?? "",
    );
  });
  const [errors, setErrors] = useState<Partial<Record<keyof typeof details, string>>>({});
  const editedFields = useRef(new Set<keyof CheckoutAddressDetails>());
  const editedEmail = useRef(false);
  const autofilledAddressIds = useRef(new Set<number>());
  const addressSaveInFlight = useRef(false);
  const [saveAsDefault, setSaveAsDefault] = useState(false);
  const [updateSavedDefault, setUpdateSavedDefault] = useState(false);
  const [defaultAddressConflict, setDefaultAddressConflict] = useState(false);
  const [addressLabel, setAddressLabel] = useState("Home");
  const [isSavingAddress, setIsSavingAddress] = useState(false);
  const [addressSaveError, setAddressSaveError] = useState<string | null>(null);
  const [checkoutRecoveryError, setCheckoutRecoveryError] = useState<string | null>(null);
  const [recoveredOrderId, setRecoveredOrderId] = useState<number | null>(null);
  const [couponInput, setCouponInput] = useState("");
  const [appliedCouponCode, setAppliedCouponCode] = useState<string | null>(null);
  const [couponValidationAttempt, setCouponValidationAttempt] = useState(0);
  const items = cartItems.map((item) => ({
    id: String(item.id),
    product: item.product,
    quantity: item.quantity,
    size: item.variant?.size || "Standard",
    color: item.variant?.color || "Selected",
    lineTotal: item.lineTotal,
  }));
  const cartKey = cartItems
    .map((item) =>
      JSON.stringify([
        item.id,
        item.product.backendId ?? item.product.id,
        item.product.category,
        item.variant?.id ?? null,
        item.quantity,
        item.unitPrice,
        item.lineTotal,
      ]),
    )
    .sort()
    .join(",");
  const checkoutEnabled = Boolean(session) && !isLoading && !error && items.length > 0;
  const addressesQuery = useQuery({
    queryKey: ["haston", "addresses", session?.id],
    queryFn: hastonApi.addresses,
    enabled: Boolean(session),
  });
  const defaultAddress = addressesQuery.data?.find((address) => address.isDefault);
  const totalsQuery = useQuery({
    queryKey: ["haston", "checkout-validation", cartKey],
    queryFn: () => hastonApi.validateCheckout(),
    enabled: checkoutEnabled,
    refetchOnMount: "always",
  });
  const couponTotalsQuery = useQuery({
    queryKey: ["haston", "checkout-validation", cartKey, "coupon", appliedCouponCode, couponValidationAttempt],
    queryFn: () => hastonApi.validateCheckout(appliedCouponCode || undefined),
    enabled: checkoutEnabled && Boolean(appliedCouponCode),
    refetchOnMount: "always",
  });
  const baseTotals =
    totalsQuery.isSuccess && !totalsQuery.isFetching ? totalsQuery.data : undefined;
  const couponTotals =
    couponTotalsQuery.isSuccess && !couponTotalsQuery.isFetching
      ? couponTotalsQuery.data
      : undefined;
  const totals = appliedCouponCode ? couponTotals || baseTotals : baseTotals;
  const isApplyingCoupon = Boolean(appliedCouponCode) && couponTotalsQuery.isFetching;
  const isSameCouponPending =
    isApplyingCoupon &&
    couponInput.trim().toUpperCase() === appliedCouponCode?.trim().toUpperCase();
  const couponInputNeedsApply =
    Boolean(couponInput.trim()) &&
    couponInput.trim().toUpperCase() !== appliedCouponCode?.trim().toUpperCase();
  const couponNeedsValidation = Boolean(appliedCouponCode) && !couponTotals;
  const cannotContinueToPayment = couponInputNeedsApply || couponNeedsValidation;
  const couponErrorMessage =
    couponTotalsQuery.error instanceof ApiError &&
    [400, 404, 422].includes(couponTotalsQuery.error.status)
      ? "That coupon code is invalid or unavailable."
      : "We couldn't validate this code. Please check your connection and try again.";
  const buildCheckoutFingerprintInput = (): CheckoutFingerprintInput | null => {
    if (!session) return null;
    const address = buildCheckoutAddressSnapshot(details, details.email);
    return {
      customerId: session.id,
      cart: cartItems.map((item) => ({
        productId: item.product.backendId ?? item.product.id,
        variantId: item.variant?.id ?? null,
        quantity: item.quantity,
      })),
      shippingAddress: address,
      billingAddress: address,
      couponCode: couponTotals && appliedCouponCode ? appliedCouponCode.trim() : null,
    };
  };
  const checkoutFingerprintInputRef = useRef<CheckoutFingerprintInput | null>(null);
  useEffect(() => {
    checkoutFingerprintInputRef.current = buildCheckoutFingerprintInput();
  });

  const applyCouponCode = (couponCode: string) => {
    const trimmedCode = couponCode.trim();
    if (!trimmedCode) return;
    setCouponInput(trimmedCode);
    setAppliedCouponCode(trimmedCode);
    setCouponValidationAttempt((attempt) => attempt + 1);
    setCheckoutRecoveryError(null);
  };

  const updateDetail = (field: keyof typeof details, value: string) => {
    if (field === "email") editedEmail.current = true;
    else editedFields.current.add(field);
    setDetails((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setAddressSaveError(null);
    setCheckoutRecoveryError(null);
  };

  const continueToPayment = async () => {
    if (addressSaveInFlight.current) return;
    const checkoutSession = session;
    if (!checkoutSession) return;

    const nextErrors = validateDetails(details);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || cannotContinueToPayment) return;

    addressSaveInFlight.current = true;
    setIsSavingAddress(true);
    setCheckoutRecoveryError(null);
    try {
      if (updateSavedDefault || (saveAsDefault && !defaultAddressConflict)) {
        if (saveAsDefault && !addressLabel.trim()) {
          setAddressSaveError("Enter a label for this saved address.");
          return;
        }

        setAddressSaveError(null);
        try {
          await saveCheckoutAddressAsDefault(
            hastonApi,
            buildSavedAddressInput(details, addressLabel),
            updateSavedDefault,
          );
        } catch (saveError) {
          if (saveError instanceof CheckoutDefaultAddressConflictError) {
            setDefaultAddressConflict(true);
            setSaveAsDefault(false);
            setUpdateSavedDefault(false);
            setAddressSaveError(null);
            return;
          }
          setAddressSaveError(
            saveError instanceof Error
              ? saveError.message
              : "Unable to save this address. Please try again.",
          );
          return;
        }
      }

      const address = buildCheckoutAddressSnapshot(details, details.email);
      const couponCode = couponTotals && appliedCouponCode ? appliedCouponCode.trim() : null;
      const currentFingerprintInput: CheckoutFingerprintInput = {
        customerId: checkoutSession.id,
        cart: cartItems.map((item) => ({
          productId: item.product.backendId ?? item.product.id,
          variantId: item.variant?.id ?? null,
          quantity: item.quantity,
        })),
        shippingAddress: address,
        billingAddress: address,
        couponCode,
      };
      const checkoutFingerprint = await fingerprintCheckoutInputs(currentFingerprintInput);
      const previousDraft = readCheckoutDraft();
      const previousCodRetryMarkerKey = previousDraft?.idempotencyKey
        ? `haston_cod_retry:${previousDraft.idempotencyKey}`
        : null;
      const previousCodRetryMarker = previousCodRetryMarkerKey
        ? sessionStorage.getItem(previousCodRetryMarkerKey)
        : null;
      const legacyCodRetry = previousCodRetryMarker === "true";
      const hasPreviousAttempt = Boolean(
        previousDraft?.razorpayRequestStarted ||
        previousDraft?.paymentAttemptKey ||
        previousDraft?.paymentId ||
        previousDraft?.codRequestStarted ||
        legacyCodRetry,
      );
      const recoveryFlow = await resolveCheckoutRecoveryFlow({
        previousDraft,
        currentFingerprint: checkoutFingerprint,
        hasPreviousAttempt,
        queryPaymentStatus: () =>
          previousDraft?.idempotencyKey
            ? hastonApi.razorpayPaymentStatus({
                idempotencyKey:
                  legacyCodRetry && !previousDraft.paymentAttemptKey
                    ? `cod_${previousDraft.idempotencyKey}`
                    : previousDraft.idempotencyKey,
                ...(previousDraft.paymentAttemptKey
                  ? { paymentAttemptKey: previousDraft.paymentAttemptKey }
                  : {}),
              })
            : Promise.resolve(null),
        readCurrentFingerprint: async () => {
          const latestInputs = checkoutFingerprintInputRef.current;
          return latestInputs ? fingerprintCheckoutInputs(latestInputs) : "";
        },
        clearPreviousRetryMarker: () => {
          if (!previousCodRetryMarkerKey) return true;
          return previousCodRetryMarker === null
            ? sessionStorage.getItem(previousCodRetryMarkerKey) === null
            : clearMatchingStorageMarker(
                sessionStorage,
                previousCodRetryMarkerKey,
                previousCodRetryMarker,
              );
        },
        createKey: createCheckoutIdempotencyKey,
      });

      if (recoveryFlow.action === "block") {
        if (recoveryFlow.recoveredOrderId) {
          setRecoveredOrderId(recoveryFlow.recoveredOrderId);
        }
        const blockedReason =
          recoveryFlow.previousDecision?.action === "block"
            ? recoveryFlow.previousDecision.reason
            : null;
        setCheckoutRecoveryError(
          recoveryFlow.reason === "changed_during_status"
            ? "Your checkout changed while we checked the previous order. No new payment was started. Review the confirmed order and try again."
            : recoveryFlow.reason === "untrusted_previous_fingerprint"
              ? "A previous order was confirmed, but its saved checkout details cannot be verified. No new payment was started."
              : recoveryFlow.reason === "same_attempt_fingerprint_mismatch"
                ? "The previous payment attempt is still open. Restore its original checkout details before continuing."
                : recoveryFlow.reason === "retry_marker_changed"
                  ? "The previous checkout retry state changed. Refresh checkout and verify its status before continuing."
                  : recoveryFlow.reason === "payment_blocked" && blockedReason === "manual_review"
                    ? "This checkout requires support review. Do not start another payment or order."
                    : recoveryFlow.reason === "payment_blocked"
                      ? "The previous checkout is still unresolved. Check its payment status before starting another attempt."
                      : "We couldn't safely verify this checkout. No new payment was started.",
        );
        return;
      }

      if (recoveryFlow.action === "recover_order") {
        window.location.assign(`/order-confirmation?orderId=${recoveryFlow.orderId}`);
        return;
      }

      const { identity, previousDecision } = recoveryFlow;
      const reusePreviousAttempt =
        identity.reused && previousDecision?.action === "retry_same_attempt";
      saveCheckoutDraft({
        ...(reusePreviousAttempt && previousDraft ? previousDraft : {}),
        idempotencyKey: identity.idempotencyKey,
        checkoutFingerprint: identity.checkoutFingerprint,
        paymentMethod: "razorpay",
        shippingAddress: address,
        billingAddress: address,
        ...(couponCode ? { couponCode } : {}),
        ...(!reusePreviousAttempt
          ? {
              paymentAttemptKey: undefined,
              paymentCartFingerprint: undefined,
              paymentId: undefined,
              razorpayOrderId: undefined,
              razorpayRequestStarted: false,
              codRequestStarted: false,
              paymentRecoveryState: undefined,
            }
          : { paymentRecoveryState: undefined }),
      });
      if (recoveryFlow.recoveredOrderId) {
        setRecoveredOrderId(recoveryFlow.recoveredOrderId);
        return;
      }
      window.location.assign("/payment");
    } catch (recoveryError) {
      setCheckoutRecoveryError(
        recoveryError instanceof Error
          ? recoveryError.message
          : "Unable to verify the previous checkout. Do not start another attempt.",
      );
    } finally {
      addressSaveInFlight.current = false;
      setIsSavingAddress(false);
    }
  };

  useEffect(() => {
    if (!sessionLoading && !session) {
      void navigate({ to: "/login", replace: true });
      return;
    }
    if (!session) return;
    if (!editedEmail.current) {
      setDetails((current) => ({ ...current, email: current.email || session.email || "" }));
    }
  }, [navigate, session, sessionLoading]);

  useEffect(() => {
    if (!addressesQuery.isSuccess || !defaultAddress) return;
    if (autofilledAddressIds.current.has(defaultAddress.id)) return;

    autofilledAddressIds.current.add(defaultAddress.id);
    const mappedAddress = mapSavedAddressToCheckout(defaultAddress, session?.name);
    setDetails((current) =>
      fillUntouchedCheckoutAddressFields(current, mappedAddress, editedFields.current),
    );
  }, [addressesQuery.isSuccess, defaultAddress, session?.name]);

  useEffect(() => {
    if (error instanceof ApiError && error.status === 401) {
      clearCustomerSession();
      void navigate({ to: "/login", replace: true });
    }
  }, [error, navigate]);

  useEffect(() => {
    if (addressesQuery.error instanceof ApiError && addressesQuery.error.status === 401) {
      clearCustomerSession();
      void navigate({ to: "/login", replace: true });
    }
  }, [addressesQuery.error, navigate]);

  useEffect(() => {
    const suggestedCode = consumeCheckoutCouponSuggestion();
    if (!suggestedCode) return;
    setCouponInput(suggestedCode);
    setAppliedCouponCode(suggestedCode);
    setCouponValidationAttempt((attempt) => attempt + 1);
  }, []);

  if (sessionLoading) {
    return <p className="mx-auto min-h-[70vh] max-w-2xl px-6 py-16 text-center text-sm text-muted-foreground">Restoring your session...</p>;
  }
  if (!session) return null;
  if (isLoading) {
    return <p className="mx-auto min-h-[70vh] max-w-2xl px-6 py-16 text-center text-sm text-muted-foreground">Loading your checkout...</p>;
  }
  if (error) {
    return <p role="alert" className="mx-auto min-h-[70vh] max-w-2xl px-6 py-16 text-center text-sm text-destructive">Unable to load your bag. Please return to your cart and try again.</p>;
  }
  if (cartItems.length === 0) {
    return (
      <section className="mx-auto grid min-h-[70vh] max-w-2xl place-items-center px-6 py-16 text-center">
        <div>
          <p className="text-eyebrow text-muted-foreground">Checkout unavailable</p>
          <h1 className="mt-4 text-display text-4xl">Your bag is empty.</h1>
          <LuxeButton to="/collections" className="mt-8" arrow>
            Continue shopping
          </LuxeButton>
        </div>
      </section>
    );
  }

  return (
    <section className="mx-auto min-h-[80vh] max-w-[1600px] px-6 py-10 md:px-10">
      <Link to="/" className="text-display text-xl tracking-[0.3em]">
        HASTON
      </Link>

      <div className="mt-6 grid gap-7 lg:grid-cols-[1fr_440px]">
        <div>
          <div className="space-y-6">
            <h2 className="text-display text-3xl">Contact & delivery</h2>
            <Field
              label="Email"
              placeholder="your@email.com"
              value={details.email}
              error={errors.email}
              onChange={(value) => updateDetail("email", value)}
            />
            <Field
              label="Phone"
              placeholder="10-digit mobile number"
              value={details.phone}
              error={errors.phone}
              onChange={(value) => updateDetail("phone", value)}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="First name"
                value={details.firstName}
                error={errors.firstName}
                onChange={(value) => updateDetail("firstName", value)}
              />
              <Field
                label="Last name"
                value={details.lastName}
                error={errors.lastName}
                onChange={(value) => updateDetail("lastName", value)}
              />
            </div>
            <Field
              label="Address"
              value={details.address}
              error={errors.address}
              onChange={(value) => updateDetail("address", value)}
            />
            <Field
              label="Address line 2 (optional)"
              value={details.line2}
              onChange={(value) => updateDetail("line2", value)}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="City"
                value={details.city}
                error={errors.city}
                onChange={(value) => updateDetail("city", value)}
              />
              <Field
                label="State"
                value={details.state}
                error={errors.state}
                onChange={(value) => updateDetail("state", value)}
              />
              <Field
                label="Postal code"
                value={details.postalCode}
                error={errors.postalCode}
                onChange={(value) => updateDetail("postalCode", value)}
              />
              <Field
                label="Country"
                value={details.country}
                error={errors.country}
                onChange={(value) => updateDetail("country", value)}
              />
            </div>
            {addressesQuery.isLoading && (
              <p role="status" className="text-xs text-muted-foreground">
                Checking for saved addresses...
              </p>
            )}
            {addressesQuery.isError && (
              <div className="space-y-2" role="alert">
                <p className="text-xs text-destructive">
                  Saved addresses could not be loaded. You can still check out; retry to enable saved-address options.
                </p>
                <button
                  type="button"
                  onClick={() => void addressesQuery.refetch()}
                  className="text-[10px] uppercase tracking-[0.2em] underline underline-offset-4"
                >
                  Retry
                </button>
              </div>
            )}
            {!defaultAddressConflict && addressesQuery.isSuccess && defaultAddress && (
              <div className="space-y-2 rounded-md border border-border bg-card p-4">
                <p className="text-xs text-muted-foreground">
                  Your default saved address is prefilled in blank fields. Changes apply to this order only unless you choose to update it.
                </p>
                <label className="flex items-start gap-3 text-xs leading-relaxed">
                  <input
                    type="checkbox"
                    checked={updateSavedDefault}
                    onChange={(event) => {
                      setUpdateSavedDefault(event.target.checked);
                      setAddressSaveError(null);
                    }}
                    className="mt-0.5 accent-primary"
                  />
                  <span>Update my saved default address for future orders.</span>
                </label>
              </div>
            )}
            {!defaultAddressConflict && addressesQuery.isSuccess && !defaultAddress && (
              <div className="space-y-3 rounded-md border border-border bg-card p-4">
                <label className="flex items-start gap-3 text-xs leading-relaxed">
                  <input
                    type="checkbox"
                    checked={saveAsDefault}
                    onChange={(event) => {
                      setSaveAsDefault(event.target.checked);
                      setAddressSaveError(null);
                    }}
                    className="mt-0.5 accent-primary"
                  />
                  <span>Save this address as my default for future orders.</span>
                </label>
                {saveAsDefault && (
                  <Field
                    label="Address label"
                    value={addressLabel}
                    onChange={(value) => {
                      setAddressLabel(value);
                      setAddressSaveError(null);
                    }}
                  />
                )}
              </div>
            )}
          </div>

          {defaultAddressConflict && (
            <div
              role="alert"
              className="mt-4 space-y-3 rounded-md border border-border bg-card p-4"
            >
              <p className="text-xs text-muted-foreground">
                A default saved address now exists. Your checkout details are unchanged. You can continue with this order only, or explicitly choose to update the saved default.
              </p>
              <label className="flex items-start gap-3 text-xs leading-relaxed">
                <input
                  type="checkbox"
                  checked={updateSavedDefault}
                  onChange={(event) => {
                    setUpdateSavedDefault(event.target.checked);
                    setAddressSaveError(null);
                  }}
                  className="mt-0.5 accent-primary"
                />
                <span>Update the existing default with my checkout details.</span>
              </label>
            </div>
          )}

          {addressSaveError && (
            <p role="alert" className="mt-4 text-xs text-destructive">
              {addressSaveError}
            </p>
          )}
          {checkoutRecoveryError && (
            <div role="alert" className="mt-4 space-y-2 text-xs text-destructive">
              <p>{checkoutRecoveryError}</p>
              {recoveredOrderId && (
                <Link
                  to="/order-confirmation"
                  search={{ orderId: recoveredOrderId }}
                  className="underline underline-offset-4"
                >
                  View the previously confirmed order
                </Link>
              )}
            </div>
          )}
          {recoveredOrderId && !checkoutRecoveryError && (
            <p role="status" className="mt-4 text-xs text-muted-foreground">
              Your earlier order remains available.{" "}
              <Link
                to="/order-confirmation"
                search={{ orderId: recoveredOrderId }}
                className="underline underline-offset-4"
              >
                View the confirmed order
              </Link>
              . Your current checkout is saved separately; continue to payment when ready.
            </p>
          )}

          <div className="mt-6 flex justify-end">
            <LuxeButton
              onClick={() => void continueToPayment()}
              disabled={cannotContinueToPayment || isSavingAddress}
              arrow
            >
              {isSavingAddress ? "Checking checkout..." : "Continue to payment"}
            </LuxeButton>
          </div>
        </div>

        <aside className="md:sticky md:top-16 md:self-start">
          <div className="rounded-md border border-border bg-card p-8 soft-shadow">
            <p className="text-eyebrow">Order summary</p>
            <div className="mt-6 space-y-4">
              {items.map(({ product, quantity, color, size, lineTotal }) => (
                <div key={product.id} className="flex gap-4">
                  <img
                    src={product.image}
                    alt={product.name}
                    className="h-20 w-16 shrink-0 rounded object-cover"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{product.name}</p>
                    <p className="text-[11px] uppercase tracking-[0.24em] text-muted-foreground">
                      {color} · Size {size} · Qty {quantity}
                    </p>
                  </div>
                  <p className="text-sm">{inr(lineTotal)}</p>
                </div>
              ))}
            </div>
            <div className="mt-6 border-y border-border py-5">
              <p className="text-eyebrow">Coupon code</p>
              <form
                className="mt-3 flex flex-wrap gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  applyCouponCode(couponInput);
                }}
              >
                <input
                  aria-label="Coupon code"
                  autoComplete="off"
                  value={couponInput}
                  onChange={(event) => setCouponInput(event.target.value)}
                  placeholder="Enter code"
                  className="min-w-0 flex-1 rounded-md border border-border bg-transparent px-3 py-2 text-sm uppercase placeholder:normal-case focus:border-primary focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!couponInput.trim() || isSameCouponPending}
                  className="rounded-md border border-primary px-4 py-2 text-[10px] uppercase tracking-[0.2em] text-primary transition-colors hover:bg-primary hover:text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isSameCouponPending ? "Checking..." : "Apply"}
                </button>
                {appliedCouponCode && (
                  <button
                    type="button"
                    onClick={() => {
                      setAppliedCouponCode(null);
                      setCouponInput("");
                      void totalsQuery.refetch();
                    }}
                    className="px-2 py-2 text-[10px] uppercase tracking-[0.2em] text-muted-foreground transition-colors hover:text-foreground"
                  >
                    Remove
                  </button>
                )}
              </form>
              {isApplyingCoupon && (
                <p role="status" className="mt-3 text-xs text-muted-foreground">
                  Checking coupon...
                </p>
              )}
              {!isApplyingCoupon && appliedCouponCode && couponTotals && (
                <p role="status" className="mt-3 text-xs text-emerald-700">
                  Coupon {appliedCouponCode} applied.
                </p>
              )}
              {!isApplyingCoupon && appliedCouponCode && couponTotalsQuery.isError && (
                <p role="alert" className="mt-3 text-xs text-destructive">
                  {couponErrorMessage}
                </p>
              )}
              {couponInputNeedsApply && (
                <p role="status" className="mt-3 text-xs text-muted-foreground">
                  Apply this code or clear it before continuing.
                </p>
              )}
            </div>
            <CouponSuggestions
              cartKey={cartKey}
              userId={session.id}
              appliedCode={couponTotals ? appliedCouponCode : null}
              applyingCode={isApplyingCoupon ? appliedCouponCode : null}
              onApply={applyCouponCode}
            />
            <div className="mt-6 hairline pt-6 space-y-2 text-sm">
              <div className="flex justify-between text-muted-foreground">
                <span>Subtotal</span>
                    <span className="text-foreground">{totals ? inr(totals.subtotal) : "Calculating..."}</span>
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span>Discount</span>
                <span className="text-foreground">
                  {totals
                    ? totals.discount > 0
                      ? `-${inr(totals.discount)}`
                      : inr(totals.discount)
                    : "Calculating..."}
                </span>
              </div>
              <div className="flex justify-between text-muted-foreground">
                <span>Shipping</span>
                <span className="text-foreground">
                    {totals ? (totals.shipping === 0 ? "Complimentary" : inr(totals.shipping)) : "Calculating..."}
                </span>
              </div>
              <div className="mt-3 flex justify-between hairline pt-3 text-lg">
                <span className="text-display">Total</span>
                <span className="font-medium">{totals ? inr(totals.total) : "Calculating..."}</span>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}

function Field({
  label,
  placeholder,
  value,
  error,
  onChange,
}: {
  label: string;
  placeholder?: string;
  value: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className="text-[10px] uppercase tracking-[0.28em] text-muted-foreground">{label}</span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        aria-invalid={Boolean(error)}
        placeholder={placeholder}
        className={`mt-2 block w-full rounded-md border bg-transparent px-4 py-3 text-sm transition-colors focus:border-primary focus:outline-none ${error ? "border-destructive" : "border-border"}`}
      />
      {error && <span className="mt-1 block text-xs text-destructive">{error}</span>}
    </label>
  );
}

function validateDetails(details: Record<string, string>) {
  const errors: Partial<Record<keyof typeof details, string>> = {};
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email.trim()))
    errors.email = "Enter a valid email address.";
  if (!/^(?:91)?[6-9]\d{9}$/.test(details.phone.replace(/\D/g, "")))
    errors.phone = "Enter a valid 10-digit mobile number.";
  if (!details.firstName.trim()) errors.firstName = "First name is required.";
  if (!details.lastName.trim()) errors.lastName = "Last name is required.";
  if (!details.address.trim()) errors.address = "Address is required.";
  if (!details.city.trim()) errors.city = "City is required.";
  if (details.state.trim().length < 2) errors.state = "Enter a valid state.";
  if (!/^\d{5,6}(-\d{4})?$/.test(details.postalCode.trim()))
    errors.postalCode = "Enter a valid postal code.";
  if (!details.country.trim()) errors.country = "Country is required.";
  return errors;
}
