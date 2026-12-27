import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Lock, ShieldCheck } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { inr } from "@/lib/haston-data";
import {
  createPaymentAttemptKey,
  readCheckoutDraft,
  saveCheckoutCouponSuggestion,
  saveCheckoutDraft,
  type OrderDraft,
} from "@/lib/mock-commerce";
import {
  hastonApi,
  type CartItem,
  type RazorpayOrderResponse,
  type RazorpayPaymentStatusResponse,
} from "@/lib/haston-api";
import { ApiError, apiRequest } from "@/lib/api-client";
import {
  isCodAvailable,
  paymentMethodAfterStorefrontConfigRefresh,
  submitCodIfAvailable,
} from "@/lib/storefront-config";
import { loadRazorpayCheckout } from "@/lib/payment/razorpay-loader";
import {
  buildRazorpayOrderBody,
  InvalidRazorpayCartError,
  mapExpectedCart,
  RAZORPAY_ORDER_ENDPOINT,
} from "@/lib/razorpay-order-request";
import { useHastonCart } from "@/hooks/use-haston-cart";
import { LuxeButton } from "@/components/ui-haston/LuxeButton";
import {
  authorizePaymentSubmission,
  canSwitchPaymentMethod,
  codCheckoutIdempotencyKey,
  createSharedCodRetryMarker,
  clearMatchingStorageMarker,
  clearMatchingPaymentAttempt,
  decidePaymentRecovery,
  isLegacyCodRetryMarker,
  paymentRecoveryOrderUrl,
  runCodSubmissionPreflight,
  runWithCheckoutAttemptLock,
} from "@/lib/checkout-recovery";

export const Route = createFileRoute("/payment")({
  head: () => ({
    meta: [
      { title: "Payment — HASTON" },
      { name: "description", content: "Complete your HASTON order." },
    ],
  }),
  component: Payment,
});

const RAZORPAY_PUBLIC_KEY = import.meta.env.VITE_RAZORPAY_KEY_ID || "";
type PaymentState = "idle" | "creating" | "opening" | "verifying" | "failed";
type CheckoutPaymentMethod = "razorpay" | "cod";
const COD_RETRY_STORAGE_PREFIX = "haston_cod_retry:";
const CHECKOUT_DRAFT_STORAGE_KEY = "haston_checkout_draft";

const codRetryStorageKeyFor = (idempotencyKey: string) =>
  `${COD_RETRY_STORAGE_PREFIX}${idempotencyKey}`;

const cartFingerprintFor = (items: CartItem[]) =>
  JSON.stringify(
    items
      .map((item) => [
        item.id,
        item.product.backendId ?? item.product.id,
        item.product.category,
        item.variant?.id ?? null,
        item.quantity,
        item.unitPrice,
        item.lineTotal,
      ])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
  );

function Payment() {
  const [draft, setDraft] = useState<OrderDraft | null>(null);
  const [paymentOrder, setPaymentOrder] = useState<RazorpayOrderResponse | null>(null);
  const [reviewedTotalInPaise, setReviewedTotalInPaise] = useState<number | null>(null);
  const [confirmedAmountInPaise, setConfirmedAmountInPaise] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [paymentState, setPaymentState] = useState<PaymentState>("idle");
  const [paymentActionInProgress, setPaymentActionInProgress] = useState(false);
  const paymentActionLocked = useRef(false);
  const [selectedPaymentMethod, setSelectedPaymentMethod] =
    useState<CheckoutPaymentMethod>("razorpay");
  const [codError, setCodError] = useState("");
  const [codSubmitting, setCodSubmitting] = useState(false);
  const [codRetryRequired, setCodRetryRequired] = useState(false);
  const [legacyCodRetry, setLegacyCodRetry] = useState(false);
  const [codRetryMarker, setCodRetryMarker] = useState<string | null>(null);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [recoveryChecking, setRecoveryChecking] = useState(false);
  const [recoveryBlocked, setRecoveryBlocked] = useState(false);
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const codActionLocked = useRef(false);
  const initialRecoveryCheck = useRef(false);
  const navigate = useNavigate();
  const { items, isLoading: cartLoading, error: cartError, refetch: refetchCart } = useHastonCart();
  const cartKey = cartFingerprintFor(items);
  const invalidCouponDraft =
    draft !== null &&
    draft.couponCode !== undefined &&
    (typeof draft.couponCode !== "string" || !draft.couponCode.trim());
  const couponCode =
    typeof draft?.couponCode === "string" ? draft.couponCode.trim() : undefined;
  const totalsQuery = useQuery({
    queryKey: ["haston", "checkout-validation", cartKey, couponCode || null],
    queryFn: () => hastonApi.validateCheckout(couponCode),
    enabled: Boolean(draft) && !invalidCouponDraft && !draft?.paymentRecoveryState && items.length > 0,
  });
  const storefrontConfigQuery = useQuery({
    queryKey: ["haston", "storefront-config"],
    queryFn: hastonApi.storefrontConfig,
    refetchInterval: 30_000,
    refetchIntervalInBackground: true,
  });
  const codAvailable = isCodAvailable(storefrontConfigQuery.data, {
    isFetching: storefrontConfigQuery.isFetching,
    isError: storefrontConfigQuery.isError,
  });

  useEffect(() => {
    const nextPaymentMethod = paymentMethodAfterStorefrontConfigRefresh(
      selectedPaymentMethod,
      storefrontConfigQuery.data,
      {
        isFetching: storefrontConfigQuery.isFetching,
        isError: storefrontConfigQuery.isError,
      },
    );
    if (nextPaymentMethod !== selectedPaymentMethod) {
      setSelectedPaymentMethod(nextPaymentMethod);
    }
  }, [
    selectedPaymentMethod,
    storefrontConfigQuery.data,
    storefrontConfigQuery.isFetching,
    storefrontConfigQuery.isError,
  ]);

  useEffect(() => {
    const checkoutDraft = readCheckoutDraft();
    setDraft(checkoutDraft);
    const retryMarker = checkoutDraft?.idempotencyKey
      ? sessionStorage.getItem(codRetryStorageKeyFor(checkoutDraft.idempotencyKey))
      : null;
    const hasRetryMarker = Boolean(retryMarker);
    setCodRetryMarker(retryMarker);
    setLegacyCodRetry(isLegacyCodRetryMarker(retryMarker));
    if (hasRetryMarker) {
      setSelectedPaymentMethod("cod");
      setCodRetryRequired(true);
    }
    setDraftLoaded(true);
  }, []);

  const releasePaymentAction = () => {
    paymentActionLocked.current = false;
    setPaymentActionInProgress(false);
  };

  const requireRecovery = (
    recoveryState: NonNullable<OrderDraft["paymentRecoveryState"]>,
    sourceDraft: OrderDraft | null = draft,
  ) => {
    if (!sourceDraft) return;
    const recoveryDraft: OrderDraft = { ...sourceDraft, paymentRecoveryState: recoveryState };
    saveCheckoutDraft(recoveryDraft);
    setDraft(recoveryDraft);
    setPaymentOrder(null);
    setConfirmedAmountInPaise(null);
    setPaymentState("failed");
    setError("");
    releasePaymentAction();
  };

  const returnToCheckout = () => {
    if (!draft) return;
    if (draft.couponCode?.trim()) saveCheckoutCouponSuggestion(draft.couponCode.trim());
    void navigate({ to: "/checkout" });
  };

  const requireCodRetry = (candidate: OrderDraft | null = draft) => {
    if (!candidate?.idempotencyKey) return null;
    const retryDraft = { ...candidate, codRequestStarted: true };
    const marker = createSharedCodRetryMarker(createPaymentAttemptKey(candidate.idempotencyKey));
    saveCheckoutDraft(retryDraft);
    setDraft(retryDraft);
    sessionStorage.setItem(codRetryStorageKeyFor(candidate.idempotencyKey), marker);
    setCodRetryMarker(marker);
    setCodRetryRequired(true);
    setLegacyCodRetry(false);
    setSelectedPaymentMethod("cod");
    return marker;
  };

  const clearCodRetryMarker = useCallback(
    (candidate: OrderDraft, expectedMarker: string | null = codRetryMarker) => {
      const storageKey = codRetryStorageKeyFor(candidate.idempotencyKey);
      if (!expectedMarker) return sessionStorage.getItem(storageKey) === null;
      const cleared = clearMatchingStorageMarker(sessionStorage, storageKey, expectedMarker);
      if (cleared) {
        setCodRetryMarker(null);
        setCodRetryRequired(false);
        setLegacyCodRetry(false);
      }
      return cleared;
    },
    [codRetryMarker],
  );

  const hasStartedAttempt = useCallback(
    (candidate: OrderDraft | null) =>
      Boolean(
        candidate?.paymentAttemptKey ||
        candidate?.razorpayRequestStarted ||
        candidate?.codRequestStarted ||
        candidate?.paymentId ||
        candidate?.razorpayOrderId ||
        codRetryMarker !== null,
      ),
    [codRetryMarker],
  );

  const queryPaymentStatus = useCallback(
    (
      candidate: OrderDraft,
      useLegacyCodKey = legacyCodRetry,
      idempotencyKey = codCheckoutIdempotencyKey(
        candidate.idempotencyKey,
        useLegacyCodKey,
        candidate.paymentAttemptKey,
      ),
    ): Promise<RazorpayPaymentStatusResponse> =>
      hastonApi.razorpayPaymentStatus({
        idempotencyKey,
        ...(candidate.paymentAttemptKey ? { paymentAttemptKey: candidate.paymentAttemptKey } : {}),
      }),
    [legacyCodRetry],
  );

  const applyPaymentStatus = useCallback(
    async (candidate: OrderDraft, response: RazorpayPaymentStatusResponse) => {
      const decision = decidePaymentRecovery(response);
      if (decision.action === "recover_order") {
        window.location.assign(paymentRecoveryOrderUrl(response)!);
        return decision;
      }
      if (decision.action === "retry_new_attempt" && candidate.paymentAttemptKey) {
        const cleared = clearMatchingPaymentAttempt(
          sessionStorage,
          CHECKOUT_DRAFT_STORAGE_KEY,
          candidate.idempotencyKey,
          candidate.paymentAttemptKey,
        );
        if (!cleared) {
          setRecoveryBlocked(true);
          setRecoveryMessage(
            "The saved payment attempt changed while being checked. Do not retry this checkout.",
          );
          return { action: "block" as const, reason: "unresolved" as const };
        }
        const updatedDraft = readCheckoutDraft();
        if (updatedDraft) setDraft(updatedDraft);
        setRecoveryMessage(
          "The previous payment attempt is confirmed failed. A new attempt may be started.",
        );
      } else if (decision.action === "retry_new_attempt") {
        const currentDraft = readCheckoutDraft();
        if (
          currentDraft?.idempotencyKey === candidate.idempotencyKey &&
          currentDraft.paymentAttemptKey === candidate.paymentAttemptKey
        ) {
          const safeDraft = { ...currentDraft };
          delete safeDraft.codRequestStarted;
          delete safeDraft.razorpayRequestStarted;
          delete safeDraft.paymentRecoveryState;
          saveCheckoutDraft(safeDraft);
          setDraft(safeDraft);
        }
        setRecoveryMessage(
          "The previous checkout is confirmed failed. A new attempt may be started.",
        );
      } else if (decision.action === "retry_same_attempt") {
        const currentDraft = readCheckoutDraft();
        if (
          currentDraft?.idempotencyKey === candidate.idempotencyKey &&
          currentDraft.paymentAttemptKey === candidate.paymentAttemptKey &&
          currentDraft.paymentRecoveryState
        ) {
          const resumableDraft = { ...currentDraft };
          delete resumableDraft.paymentRecoveryState;
          saveCheckoutDraft(resumableDraft);
          setDraft(resumableDraft);
        }
        setRecoveryMessage(
          "The existing payment order is still open. Retry will reuse that payment attempt.",
        );
      } else if (decision.action === "block") {
        setRecoveryBlocked(true);
        setRecoveryMessage(
          decision.reason === "manual_review"
            ? "This checkout requires support review. Do not start another payment or order."
            : decision.reason === "refunded"
              ? "This payment was refunded. Contact support before starting another checkout."
              : "The previous checkout is unresolved. Check its status again before retrying or switching methods.",
        );
      }
      if (decision.action !== "block") setRecoveryBlocked(false);
      return decision;
    },
    [],
  );

  const refreshPaymentStatus = useCallback(
    async (
      candidate: OrderDraft | null = draft,
      useLegacyCodKey = legacyCodRetry,
      expectedRetryMarker = codRetryMarker,
    ) => {
      if (!candidate) return null;
      setRecoveryChecking(true);
      try {
        const response = await queryPaymentStatus(candidate, useLegacyCodKey);
        const decision = decidePaymentRecovery(response);
        if (decision.action === "recover_order") {
          clearCodRetryMarker(candidate, expectedRetryMarker);
        } else if (decision.action === "retry_new_attempt") {
          if (!clearCodRetryMarker(candidate, expectedRetryMarker)) {
            setRecoveryBlocked(true);
            setRecoveryMessage(
              "The COD retry marker changed while being checked. Do not retry this checkout.",
            );
            return { action: "block" as const, reason: "unresolved" as const };
          }
        }
        return await applyPaymentStatus(candidate, response);
      } catch (statusError) {
        setRecoveryBlocked(true);
        setRecoveryMessage(
          statusError instanceof ApiError
            ? `Unable to verify the previous checkout: ${statusError.message}`
            : "Unable to verify the previous checkout. Do not start another attempt.",
        );
        return { action: "block" as const, reason: "unresolved" as const };
      } finally {
        setRecoveryChecking(false);
        setRecoveryReady(true);
      }
    },
    [
      applyPaymentStatus,
      clearCodRetryMarker,
      queryPaymentStatus,
      draft,
      legacyCodRetry,
      codRetryMarker,
    ],
  );

  const latestRecoveryValues = useRef({
    draft,
    hasStartedAttempt,
    refreshPaymentStatus,
  });

  useEffect(() => {
    latestRecoveryValues.current = {
      draft,
      hasStartedAttempt,
      refreshPaymentStatus,
    };
  }, [draft, hasStartedAttempt, refreshPaymentStatus]);

  useEffect(() => {
    if (!draftLoaded) return;
    const latest = latestRecoveryValues.current;
    if (!latest.draft) {
      setRecoveryReady(true);
      return;
    }
    if (initialRecoveryCheck.current) return;
    initialRecoveryCheck.current = true;
    if (!latest.hasStartedAttempt(latest.draft)) {
      setRecoveryReady(true);
      return;
    }
    void latest.refreshPaymentStatus(latest.draft);
  }, [draftLoaded]);

  const switchPaymentMethod = async (target: CheckoutPaymentMethod) => {
    if (!draft || target === selectedPaymentMethod || recoveryChecking) return;
    if (target === "cod") {
      if (!codAvailable) return;
      const permission = canSwitchPaymentMethod(null, target, false);
      if (permission.allowed) {
        setSelectedPaymentMethod(target);
        setRecoveryBlocked(false);
        setRecoveryMessage("The server will verify any previous payment before accepting COD.");
      }
      return;
    }
    setRecoveryChecking(true);
    setRecoveryMessage("");
    try {
      const response = await queryPaymentStatus(draft);
      const canResumeRazorpayAttempt =
        draft.paymentMethod === "razorpay" && Boolean(draft.paymentAttemptKey);
      const permission = canSwitchPaymentMethod(response, target, canResumeRazorpayAttempt);
      if ("orderId" in permission) {
        window.location.assign(`/order-confirmation?orderId=${permission.orderId}`);
        return;
      }
      if (!permission.allowed) {
        await applyPaymentStatus(draft, response);
        setRecoveryBlocked(true);
        if (!recoveryMessage) {
          setRecoveryMessage(
            permission.reason === "manual_review"
              ? "This checkout requires support review. Do not change payment methods."
              : "The previous payment is unresolved. Check its status before changing payment methods.",
          );
        }
        return;
      }
      const started = hasStartedAttempt(draft);
      if (started) await applyPaymentStatus(draft, response);
      if (started && decidePaymentRecovery(response).action === "retry_new_attempt") {
        if (!clearCodRetryMarker(draft)) {
          setRecoveryBlocked(true);
          setRecoveryMessage(
            "The COD retry marker changed while being checked. Do not retry this checkout.",
          );
          return;
        }
      }
      setSelectedPaymentMethod(target);
      setRecoveryBlocked(false);
      if (!started) setRecoveryMessage("");
    } catch (statusError) {
      setRecoveryBlocked(true);
      setRecoveryMessage(
        statusError instanceof ApiError
          ? `Unable to verify the previous checkout: ${statusError.message}`
          : "Unable to verify the previous checkout. Payment method switching is unavailable.",
      );
    } finally {
      setRecoveryChecking(false);
      setRecoveryReady(true);
    }
  };

  const submitCodOrder = async () =>
    runWithCheckoutAttemptLock(
      typeof navigator !== "undefined" ? navigator.locks : undefined,
      draft?.idempotencyKey || "uninitialized",
      async () => {
        if (codActionLocked.current || !draft || !recoveryReady || recoveryChecking) return;
        if (!codAvailable) {
          if (!storefrontConfigQuery.isFetching) setSelectedPaymentMethod("razorpay");
          return;
        }
        codActionLocked.current = true;
        setCodSubmitting(true);
        setCodError("");
        let requestStarted = false;
        let requestDraft = draft;
        const useLegacyCodKey = legacyCodRetry;

        try {
          if (!requestDraft.idempotencyKey.trim()) {
            throw new Error("This checkout has expired. Please restart checkout.");
          }
          const started = hasStartedAttempt(requestDraft);
          const codIdempotencyKey = codCheckoutIdempotencyKey(
            requestDraft.idempotencyKey,
            useLegacyCodKey,
            requestDraft.paymentAttemptKey,
          );
          await runCodSubmissionPreflight({
            readStatus: () => queryPaymentStatus(requestDraft, useLegacyCodKey, codIdempotencyKey),
            onRecoveryError: () => {
              setRecoveryBlocked(false);
              setRecoveryMessage(
                "Browser recovery could not verify the previous payment. The server will check it before accepting COD.",
              );
            },
            onBackendPreflight: () => {
              setRecoveryBlocked(false);
              setRecoveryMessage(
                "The server will verify any previous payment before accepting COD.",
              );
            },
            onConfirmedOrder: async (response) => {
              await applyPaymentStatus(requestDraft, response);
            },
            onRetryableStatus: async (response) => {
              const decision = await applyPaymentStatus(requestDraft, response);
              if (decision.action !== "retry_new_attempt") return false;
              if (started && !clearCodRetryMarker(requestDraft)) {
                setRecoveryBlocked(true);
                setRecoveryMessage(
                  "The COD retry marker changed while being checked. Do not retry this checkout.",
                );
                return false;
              }
              requestDraft = readCheckoutDraft() ?? requestDraft;
              return true;
            },
            submit: async () => {
              requestDraft = readCheckoutDraft() ?? requestDraft;
              const currentCart = await refetchCart();
              if (currentCart.error || !currentCart.data) {
                throw currentCart.error || new Error("Unable to confirm your current bag.");
              }
              if (currentCart.data.items.length === 0) {
                throw new Error("Your bag is empty. Return to checkout before placing an order.");
              }
              const codItems = currentCart.data.items.map((item) => ({
                slug: item.product.slug,
                size: item.variant?.size ?? "",
                color: item.variant?.color ?? "",
                quantity: item.quantity,
              }));
              const submission = await submitCodIfAvailable(
                () => storefrontConfigQuery.refetch(),
                async () => {
                  requestDraft = {
                    ...requestDraft,
                    codRequestStarted: true,
                    paymentRecoveryState: undefined,
                  };
                  saveCheckoutDraft(requestDraft);
                  setDraft(requestDraft);
                  requestStarted = true;
                  return hastonApi.createCodOrder({
                    idempotencyKey: codIdempotencyKey,
                    items: codItems,
                    shippingAddress: requestDraft.shippingAddress || {},
                    billingAddress:
                      requestDraft.billingAddress || requestDraft.shippingAddress || {},
                    ...(couponCode ? { couponCode } : {}),
                  });
                },
              );
              if (!submission.allowed) {
                setSelectedPaymentMethod("razorpay");
                throw new Error("Cash on delivery is currently unavailable. Please use Razorpay.");
              }
              const result = submission.result;
              if (
                result.success !== true ||
                !Number.isSafeInteger(result.orderId) ||
                result.orderId <= 0
              ) {
                const retryMarker = requireCodRetry(requestDraft);
                setCodError(
                  "We couldn't confirm the COD order response. Check its status before retrying.",
                );
                await refreshPaymentStatus(requestDraft, useLegacyCodKey, retryMarker);
                return;
              }
              clearCodRetryMarker(requestDraft);
              window.location.assign(`/order-confirmation?orderId=${result.orderId}`);
              return result;
            },
          });
        } catch (codSubmissionError) {
          const definitiveRejection =
            codSubmissionError instanceof ApiError &&
            [400, 401, 403].includes(codSubmissionError.status);
          if (requestStarted && !definitiveRejection) {
            const retryMarker = requireCodRetry(requestDraft);
            await refreshPaymentStatus(requestDraft, useLegacyCodKey, retryMarker);
          }
          if (definitiveRejection) {
            const rejectedDraft = { ...requestDraft, codRequestStarted: false };
            saveCheckoutDraft(rejectedDraft);
            setDraft(rejectedDraft);
            clearCodRetryMarker(requestDraft);
          }
          setCodError(
            codSubmissionError instanceof ApiError
              ? codSubmissionError.message
              : requestStarted
                ? "We couldn't confirm whether your COD order was placed. Check its status before retrying."
                : codSubmissionError instanceof Error
                  ? codSubmissionError.message
                  : "We couldn't place your COD order. Please try again.",
          );
        } finally {
          codActionLocked.current = false;
          setCodSubmitting(false);
        }
      },
    );

  if (!draft) {
    return (
      <section className="mx-auto grid min-h-[70vh] max-w-2xl place-items-center px-6 py-16 text-center">
        <div>
          <p className="text-eyebrow text-muted-foreground">Payment unavailable</p>
          <h1 className="mt-4 text-display text-4xl">Your checkout has expired.</h1>
          <p className="mt-4 text-sm text-muted-foreground">Return to checkout to begin a new order.</p>
          <LuxeButton to="/cart" className="mt-8" arrow>Return to bag</LuxeButton>
        </div>
      </section>
    );
  }

  if (draft.paymentRecoveryState === "verification_unresolved") {
    return (
      <section className="mx-auto grid min-h-[70vh] max-w-2xl place-items-center px-6 py-16 text-center">
        <div>
          <p className="text-eyebrow text-muted-foreground">Payment status unresolved</p>
          <h1 className="mt-4 text-display text-4xl">Please don't retry this payment.</h1>
          <p role="alert" className="mt-4 text-sm text-muted-foreground">
            We couldn't confirm the payment result. Contact support before starting another payment.
          </p>
          {draft.paymentId && (
            <p className="mt-3 text-xs text-muted-foreground">
              Payment reference: {draft.paymentId}
            </p>
          )}
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <LuxeButton
              onClick={() => void refreshPaymentStatus(draft)}
              disabled={recoveryChecking || !recoveryReady}
            >
              {recoveryChecking ? "Checking status..." : "Check payment status"}
            </LuxeButton>
            <LuxeButton to="/support" variant="outline">
              Contact support
            </LuxeButton>
          </div>
        </div>
      </section>
    );
  }

  if (draft.paymentRecoveryState) {
    return (
      <section className="mx-auto grid min-h-[70vh] max-w-2xl place-items-center px-6 py-16 text-center">
        <div>
          <p className="text-eyebrow text-muted-foreground">Checkout needs review</p>
          <h1 className="mt-4 text-display text-4xl">Your bag or payment attempt changed.</h1>
          <p className="mt-4 text-sm text-muted-foreground">
            Return to checkout to review your bag and start a fresh payment attempt.
          </p>
          <LuxeButton onClick={returnToCheckout} className="mt-8" arrow>
            Return to checkout
          </LuxeButton>
        </div>
      </section>
    );
  }

  if (invalidCouponDraft) {
    return (
      <section className="mx-auto grid min-h-[70vh] max-w-2xl place-items-center px-6 py-16 text-center">
        <div>
          <p className="text-eyebrow text-muted-foreground">Payment unavailable</p>
          <h1 className="mt-4 text-display text-4xl">Your coupon details need review.</h1>
          <p role="alert" className="mt-4 text-sm text-muted-foreground">
            Return to checkout and reapply the coupon before continuing to payment.
          </p>
          <LuxeButton to="/checkout" className="mt-8" arrow>Return to checkout</LuxeButton>
        </div>
      </section>
    );
  }

  if (cartLoading) {
    return <p className="mx-auto grid min-h-[70vh] max-w-2xl place-items-center px-6 py-16 text-sm text-muted-foreground">Loading your payment summary...</p>;
  }
  if (cartError || items.length === 0) {
    return (
      <p className="mx-auto grid min-h-[70vh] max-w-2xl place-items-center px-6 py-16 text-sm text-destructive">
        Unable to load your bag. Please return to checkout.
      </p>
    );
  }
  const paymentOrderCartMismatch =
    paymentOrder !== null &&
    (!draft.paymentCartFingerprint || cartKey !== draft.paymentCartFingerprint);
  if (paymentOrderCartMismatch) {
    return (
      <section className="mx-auto grid min-h-[70vh] max-w-2xl place-items-center px-6 py-16 text-center">
        <div>
          <p className="text-eyebrow text-muted-foreground">Payment unavailable</p>
          <h1 className="mt-4 text-display text-4xl">Cart changed — return to checkout.</h1>
          <p role="alert" className="mt-4 text-sm text-muted-foreground">
            Your cached payment order is no longer matched to the current bag. Review your cart and start a fresh checkout.
          </p>
          <LuxeButton
            onClick={() => {
              requireRecovery("restart_checkout", draft);
              returnToCheckout();
            }}
            className="mt-8"
            arrow
          >
            Return to checkout
          </LuxeButton>
        </div>
      </section>
    );
  }
  if (totalsQuery.isError) {
    return (
      <section className="mx-auto grid min-h-[70vh] max-w-2xl place-items-center px-6 py-16 text-center">
        <div>
          <p className="text-eyebrow text-muted-foreground">Payment unavailable</p>
          <h1 className="mt-4 text-display text-4xl">We couldn't confirm your checkout total.</h1>
          <p role="alert" className="mt-4 text-sm text-muted-foreground">
            Return to checkout to review the coupon and total before paying.
          </p>
          <LuxeButton to="/checkout" className="mt-8" arrow>Return to checkout</LuxeButton>
        </div>
      </section>
    );
  }
  if (totalsQuery.isFetching || !totalsQuery.data) {
    return (
      <p className="mx-auto grid min-h-[70vh] max-w-2xl place-items-center px-6 py-16 text-sm text-muted-foreground">
        Loading your payment summary...
      </p>
    );
  }

  const submitting = ["creating", "opening", "verifying"].includes(paymentState);
  const paymentMethodLocked = submitting || codSubmitting;
  const displayTotal = paymentOrder
    ? formatBackendAmount(paymentOrder.amount, paymentOrder.currency)
    : inr(totalsQuery.data.total);
  const amountChanged =
    paymentOrder !== null &&
    reviewedTotalInPaise !== null &&
    paymentOrder.amount !== reviewedTotalInPaise;
  const amountConfirmationRequired =
    amountChanged && confirmedAmountInPaise !== paymentOrder?.amount;

  const submit = async (confirmAmountInPaise: number | null = null) =>
    runWithCheckoutAttemptLock(
      typeof navigator !== "undefined" ? navigator.locks : undefined,
      draft.idempotencyKey,
      async () => {
        if (paymentActionLocked.current || !recoveryReady || recoveryBlocked || recoveryChecking)
          return;
        paymentActionLocked.current = true;
        setPaymentActionInProgress(true);
        setError("");
        if (!RAZORPAY_PUBLIC_KEY) {
          setPaymentState("failed");
          setError("Secure payment is not configured yet. Please try again later.");
          releasePaymentAction();
          return;
        }
        if (!draft.idempotencyKey) {
          setPaymentState("failed");
          setError("This checkout has expired. Please restart checkout.");
          releasePaymentAction();
          return;
        }
        if (totalsQuery.isFetching || !totalsQuery.data) {
          setPaymentState("failed");
          setError("Your checkout total is still being confirmed. Please wait and try again.");
          releasePaymentAction();
          return;
        }

        let activeDraft: OrderDraft = draft;
        try {
          const started = hasStartedAttempt(activeDraft);
          const status = await queryPaymentStatus(activeDraft);
          const authorization = authorizePaymentSubmission(status, "razorpay", started);
          if (authorization.action === "recover_order") {
            await applyPaymentStatus(activeDraft, status);
            releasePaymentAction();
            return;
          }
          if (authorization.action === "block") {
            setRecoveryBlocked(true);
            setRecoveryMessage(
              "The backend did not confirm that a payment attempt is safe. Check the checkout status before retrying.",
            );
            releasePaymentAction();
            return;
          }
          const decision = await applyPaymentStatus(activeDraft, status);
          if (decision.action !== authorization.action) {
            releasePaymentAction();
            return;
          }
          if (decision.action === "retry_new_attempt" && started) {
            if (!clearCodRetryMarker(activeDraft)) {
              setRecoveryBlocked(true);
              setRecoveryMessage(
                "The COD retry marker changed while being checked. Do not retry this checkout.",
              );
              releasePaymentAction();
              return;
            }
          }
          activeDraft = readCheckoutDraft() ?? activeDraft;

          const reviewedAmount = reviewedTotalInPaise ?? Math.round(totalsQuery.data.total * 100);
          if (reviewedTotalInPaise === null) setReviewedTotalInPaise(reviewedAmount);
          setPaymentState("creating");

          const cartBeforeOrder = await refetchCart();
          if (cartBeforeOrder.error || !cartBeforeOrder.data) {
            throw cartBeforeOrder.error || new Error("Unable to confirm your current bag.");
          }
          const requestCartFingerprint = cartFingerprintFor(cartBeforeOrder.data.items);
          if (
            requestCartFingerprint !== cartKey ||
            (activeDraft.paymentCartFingerprint &&
              requestCartFingerprint !== activeDraft.paymentCartFingerprint)
          ) {
            requireRecovery("restart_checkout", activeDraft);
            return;
          }

          const expectedCart = mapExpectedCart(cartBeforeOrder.data.items);
          const paymentAttemptKey =
            activeDraft.paymentAttemptKey || createPaymentAttemptKey(activeDraft.idempotencyKey);
          const attemptDraft: OrderDraft = {
            ...activeDraft,
            paymentAttemptKey,
            paymentCartFingerprint: activeDraft.paymentCartFingerprint || requestCartFingerprint,
            razorpayRequestStarted: true,
            codRequestStarted: false,
          };
          activeDraft = attemptDraft;
          saveCheckoutDraft(attemptDraft);
          setDraft(attemptDraft);

          const orderBody = buildRazorpayOrderBody({
            idempotencyKey: activeDraft.idempotencyKey,
            paymentAttemptKey,
            expectedCart,
            shippingAddress: activeDraft.shippingAddress || {},
            billingAddress: activeDraft.billingAddress || activeDraft.shippingAddress || {},
            couponCode,
          });
          const order: RazorpayOrderResponse = await apiRequest<RazorpayOrderResponse>(
            RAZORPAY_ORDER_ENDPOINT,
            {
              method: "POST",
              body: JSON.stringify(orderBody),
            },
          );
          const nextDraft: OrderDraft = {
            ...attemptDraft,
            paymentMethod: "razorpay",
            paymentId: order.paymentId,
            razorpayOrderId: order.razorpayOrderId,
          };
          activeDraft = nextDraft;
          saveCheckoutDraft(nextDraft);
          setDraft(nextDraft);
          setPaymentOrder(order);

          const cartAfterOrder = await refetchCart();
          if (cartAfterOrder.error || !cartAfterOrder.data) {
            throw cartAfterOrder.error || new Error("Unable to confirm your current bag.");
          }
          if (cartFingerprintFor(cartAfterOrder.data.items) !== requestCartFingerprint) {
            requireRecovery("restart_checkout", activeDraft);
            return;
          }

          if (
            order.amount !== reviewedAmount &&
            order.amount !== confirmAmountInPaise &&
            order.amount !== confirmedAmountInPaise
          ) {
            setConfirmedAmountInPaise(null);
            setPaymentState("idle");
            releasePaymentAction();
            return;
          }
          if (order.amount !== reviewedAmount) setConfirmedAmountInPaise(order.amount);

          const Razorpay = await loadRazorpayCheckout();
          setPaymentState("opening");
          let paymentOutcome: "failed" | "success" | null = null;
          const checkout = new Razorpay({
            key: RAZORPAY_PUBLIC_KEY,
            amount: order.amount,
            currency: order.currency,
            order_id: order.razorpayOrderId,
            name: "HASTON",
            description: "HASTON order payment",
            handler: async (response) => {
              if (
                !response.razorpay_payment_id ||
                !response.razorpay_order_id ||
                !response.razorpay_signature
              ) {
                requireRecovery("verification_unresolved", activeDraft);
                return;
              }
              paymentOutcome = "success";
              setPaymentState("verifying");
              try {
                const result = await hastonApi.razorpayVerify({
                  idempotencyKey: activeDraft.idempotencyKey,
                  paymentAttemptKey,
                  paymentId: order.paymentId,
                  razorpay_payment_id: response.razorpay_payment_id,
                  razorpay_order_id: response.razorpay_order_id,
                  razorpay_signature: response.razorpay_signature,
                  ...(couponCode ? { couponCode } : {}),
                  shippingAddress: activeDraft.shippingAddress || {},
                  billingAddress: activeDraft.billingAddress || activeDraft.shippingAddress || {},
                });
                if (
                  result.success === true &&
                  typeof result.orderId === "number" &&
                  Number.isSafeInteger(result.orderId) &&
                  result.orderId > 0 &&
                  (result.paymentStatus === "AUTHORIZED" || result.paymentStatus === "CAPTURED")
                ) {
                  window.location.assign(`/order-confirmation?orderId=${result.orderId}`);
                  return;
                }
                requireRecovery("verification_unresolved", activeDraft);
              } catch {
                requireRecovery("verification_unresolved", activeDraft);
              }
            },
            modal: {
              ondismiss: () => {
                if (paymentOutcome === "success") return;
                if (paymentOutcome === null) {
                  setPaymentState("failed");
                  setError("Payment was cancelled. We will recheck this attempt before any retry.");
                }
                releasePaymentAction();
              },
            },
            theme: { color: "#0E1A2B" },
          });
          checkout.on("payment.failed", () => {
            paymentOutcome = "failed";
            setPaymentState("failed");
            setError("Payment failed. Close Razorpay to recheck this attempt before retrying.");
          });

          const cartBeforeOpen = await refetchCart();
          if (cartBeforeOpen.error || !cartBeforeOpen.data) {
            requireRecovery("restart_checkout", activeDraft);
            return;
          }
          const latestCartFingerprint = cartFingerprintFor(cartBeforeOpen.data.items);
          if (
            latestCartFingerprint !== requestCartFingerprint ||
            latestCartFingerprint !== activeDraft.paymentCartFingerprint
          ) {
            requireRecovery("restart_checkout", activeDraft);
            return;
          }

          setPaymentState("opening");
          checkout.open();
        } catch (submissionError) {
          if (
            activeDraft.razorpayRequestStarted ||
            activeDraft.codRequestStarted ||
            activeDraft.paymentAttemptKey
          ) {
            requireRecovery("verification_unresolved", activeDraft);
            await refreshPaymentStatus(activeDraft);
          } else if (submissionError instanceof ApiError && submissionError.status === 409) {
            requireRecovery("restart_checkout", activeDraft);
          } else {
            setPaymentState("failed");
            setError(getPaymentError(submissionError));
          }
          releasePaymentAction();
        }
      },
    );

  return (
    <section className="mx-auto min-h-[80vh] max-w-[1600px] px-6 py-10 md:px-10">
      <div className="flex items-center justify-between border-b border-border pb-6">
        <Link to="/" className="text-display text-xl tracking-[0.3em]">HASTON</Link>
        <p className="flex items-center gap-2 text-[10px] uppercase tracking-[0.24em] text-muted-foreground"><Lock className="h-3.5 w-3.5" /> Secure checkout</p>
      </div>

      <div className="mt-10 grid gap-10 lg:grid-cols-[1fr_420px]">
        <div>
          <p className="text-eyebrow text-muted-foreground">Step 3 of 3</p>
          <h1 className="mt-3 text-display text-4xl">Complete your order.</h1>
          <fieldset className="mt-8 space-y-3">
            <legend className="text-eyebrow">Choose a payment method</legend>
            <label
              className={`flex cursor-pointer items-start gap-3 rounded-md border p-4 transition-colors ${
                selectedPaymentMethod === "razorpay" ? "border-primary bg-secondary/30" : "border-border"
              } ${paymentMethodLocked ? "cursor-not-allowed opacity-70" : "hover:border-primary"}`}
            >
              <input
                type="radio"
                name="checkout-payment-method"
                value="razorpay"
                checked={selectedPaymentMethod === "razorpay"}
                onChange={() => void switchPaymentMethod("razorpay")}
                disabled={paymentMethodLocked || !recoveryReady || recoveryChecking}
                className="mt-1 accent-primary"
              />
              <span>
                <span className="block text-sm font-medium">Option A: Pay Online</span>
                <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                  Pay securely with Razorpay Checkout. UPI is available there when enabled by the provider.
                </span>
              </span>
            </label>
            {codAvailable && (
              <label
                className={`flex cursor-pointer items-start gap-3 rounded-md border p-4 transition-colors ${
                  selectedPaymentMethod === "cod"
                    ? "border-primary bg-secondary/30"
                    : "border-border"
                } ${paymentMethodLocked ? "cursor-not-allowed opacity-70" : "hover:border-primary"}`}
              >
                <input
                  type="radio"
                  name="checkout-payment-method"
                  value="cod"
                  checked={selectedPaymentMethod === "cod"}
                  onChange={() => void switchPaymentMethod("cod")}
                  disabled={paymentMethodLocked || !recoveryReady || recoveryChecking}
                  className="mt-1 accent-primary"
                />
                <span>
                  <span className="block text-sm font-medium">Option B: Cash on Delivery</span>
                  <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                    Payment is collected on delivery. COD is subject to order eligibility and is available only for payable totals below ₹50,000.
                  </span>
                </span>
              </label>
            )}
          </fieldset>
          {recoveryMessage && (
            <p
              role={recoveryBlocked ? "alert" : "status"}
              className="mt-4 text-sm text-muted-foreground"
            >
              {recoveryMessage}
            </p>
          )}
          {recoveryBlocked && (
            <LuxeButton
              onClick={() => void refreshPaymentStatus(draft)}
              disabled={recoveryChecking}
              className="mt-4"
            >
              {recoveryChecking ? "Checking status..." : "Check payment status"}
            </LuxeButton>
          )}

          {selectedPaymentMethod === "cod" && storefrontConfigQuery.isFetching ? (
            <p role="status" className="mt-6 text-sm text-muted-foreground">
              Checking cash-on-delivery availability...
            </p>
          ) : selectedPaymentMethod === "razorpay" || !codAvailable ? (
            <>
              <div className="mt-6 rounded-md border border-border p-6">
                <div className="flex items-start gap-4">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-secondary"><ShieldCheck className="h-5 w-5" /></div>
                  <div>
                    <p className="text-sm font-medium">Pay securely with Razorpay</p>
                    <p className="mt-2 text-sm leading-6 text-muted-foreground">Complete your payment in Razorpay Checkout. Your payment credentials are handled by Razorpay and are never entered or stored by HASTON.</p>
                  </div>
                </div>
                <div className="mt-6 border-t border-border pt-5 text-sm">
                  <div className="flex justify-between"><span className="text-muted-foreground">Payment amount</span><span className="font-medium">{displayTotal}</span></div>
                  <div className="mt-2 flex justify-between"><span className="text-muted-foreground">Currency</span><span>{paymentOrder?.currency || totalsQuery.data.currency}</span></div>
                  {draft.shippingAddress && <div className="mt-4 border-t border-border pt-4"><p className="text-[10px] uppercase tracking-[0.24em] text-muted-foreground">Shipping to</p><p className="mt-2 text-sm">{draft.shippingAddress.name}</p><p className="mt-1 text-sm text-muted-foreground">{draft.shippingAddress.line1}, {draft.shippingAddress.city}, {draft.shippingAddress.state}, {draft.shippingAddress.postalCode}, {draft.shippingAddress.country}</p></div>}
                </div>
              </div>

              {amountChanged && (
                <div role="alert" className="mt-4 rounded-md border border-primary/30 bg-secondary/30 p-4">
                  <p className="text-sm font-medium">Your payable amount changed.</p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Previously reviewed: {formatBackendAmount(reviewedTotalInPaise ?? 0, paymentOrder.currency)}
                  </p>
                  <p className="mt-1 text-sm font-medium">
                    Authoritative payable amount: {displayTotal}
                  </p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    {amountConfirmationRequired
                      ? "Confirm this updated amount before opening Razorpay."
                      : "Continuing with the confirmed server-created order."}
                  </p>
                </div>
              )}
              {error && <p role="alert" className="mt-4 rounded-md border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">{error}</p>}
              <LuxeButton
                onClick={() => void submit(amountConfirmationRequired ? paymentOrder?.amount ?? null : null)}
                disabled={submitting || paymentActionInProgress}
                className="mt-6 w-full sm:w-auto"
                arrow
              >
                {paymentState === "creating"
                  ? "Preparing secure payment..."
                  : paymentState === "opening"
                    ? "Opening Razorpay..."
                    : paymentState === "verifying"
                      ? "Verifying securely..."
                      : amountConfirmationRequired
                        ? `Confirm updated total ${displayTotal}`
                        : `Pay ${displayTotal}`}
              </LuxeButton>
              <p className="mt-4 text-[10px] uppercase tracking-[0.2em] text-muted-foreground">{paymentState === "failed" ? "Your order has not been placed. You can retry this payment attempt." : "Payment is completed only after secure backend verification."}</p>
            </>
          ) : (
            <>
              <div className="mt-6 rounded-md border border-border bg-card p-6">
                <p className="text-sm font-medium">Cash on delivery</p>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">
                  Place your order now and pay the courier when it arrives. The backend will confirm COD eligibility and the final payable amount.
                </p>
                <div className="mt-5 flex justify-between border-t border-border pt-4 text-sm">
                  <span className="text-muted-foreground">Current checkout total</span>
                  <span className="font-medium">{inr(totalsQuery.data.total)}</span>
                </div>
              </div>
              {codError && <p role="alert" className="mt-4 rounded-md border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">{codError}</p>}
              {codRetryRequired && (
                <p role="status" className="mt-4 text-xs leading-5 text-muted-foreground">
                  Retry COD with this checkout before choosing another payment method; the server may already have received the first request.
                </p>
              )}
              <LuxeButton
                onClick={() => void submitCodOrder()}
                disabled={
                  codSubmitting ||
                  submitting ||
                  paymentActionInProgress ||
                  !recoveryReady ||
                  recoveryChecking
                }
                className="mt-6 w-full sm:w-auto"
                arrow
              >
                {codSubmitting ? "Placing COD order..." : "Place COD Order"}
              </LuxeButton>
              <p className="mt-4 text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                Payment is collected on delivery. Your order is not marked paid now.
              </p>
            </>
          )}
          {codError && selectedPaymentMethod === "razorpay" && (
            <p role="alert" className="mt-4 rounded-md border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive">
              {codError}
            </p>
          )}
        </div>

        <aside className="md:sticky md:top-16 md:self-start">
          <div className="rounded-md border border-border bg-card p-8 soft-shadow">
            <p className="text-eyebrow">Order summary</p>
            {amountChanged ? (
              <div className="mt-6 border-t border-border pt-6">
                <p className="text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
                  Authoritative payable amount
                </p>
                <p className="mt-2 text-display text-2xl">{displayTotal}</p>
                <p className="mt-3 text-xs leading-5 text-muted-foreground">
                  The updated order response does not include a refreshed subtotal, discount, or shipping breakdown. The previous breakdown is hidden to avoid showing stale values.
                </p>
              </div>
            ) : (
              <>
                <div className="mt-6 space-y-5">
                  {items.map((item) => <div key={item.id} className="flex gap-4"><img src={item.product.image} alt={item.product.name} className="h-24 w-20 shrink-0 rounded object-cover" /><div className="min-w-0 flex-1"><p className="text-sm">{item.product.name}</p><p className="mt-1 text-[10px] uppercase tracking-[0.2em] text-muted-foreground">{item.variant?.color || "Selected"} · Size {item.variant?.size || "Standard"} · Qty {item.quantity}</p></div><p className="text-sm">{inr(item.lineTotal)}</p></div>)}
                </div>
                <div className="mt-6 space-y-2 border-t border-border pt-6 text-sm">
                  <SummaryRow label="Subtotal" value={inr(totalsQuery.data.subtotal)} />
                  <SummaryRow label="Shipping" value={totalsQuery.data.shipping === 0 ? "Complimentary" : inr(totalsQuery.data.shipping)} />
                  <div className="mt-3 flex justify-between border-t border-border pt-3 text-lg"><span className="text-display">Total</span><span className="font-medium">{displayTotal}</span></div>
                </div>
              </>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}

function formatBackendAmount(amount: number, currency: string) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(amount / 100);
}

function getPaymentError(error: unknown) {
  if (error instanceof InvalidRazorpayCartError) return error.message;
  if (error instanceof ApiError) {
    if (error.status === 409) return error.message.includes("Cart total no longer matches") ? "Your cart amount changed. Please restart checkout before trying again." : "This payment attempt cannot continue. Please restart checkout and try again.";
    if (error.status === 401) return "Your session expired. Please sign in and try again.";
  }
  return "We could not complete payment. Please try again.";
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between text-muted-foreground"><span>{label}</span><span className="text-foreground">{value}</span></div>;
}