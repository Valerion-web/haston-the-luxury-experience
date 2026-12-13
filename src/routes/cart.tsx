import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { inr, type Product } from "@/lib/haston-data";
import { PageHero } from "@/components/ui-haston/PageHero";
import { LuxeButton } from "@/components/ui-haston/LuxeButton";
import { X, Plus, Minus, ShieldCheck } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { ProductCard } from "@/components/ui-haston/ProductCard";
import { SectionHeader } from "@/components/ui-haston/SectionHeader";
import { clearCustomerSession, useCustomerSession } from "@/hooks/use-customer-session";
import { useHastonCart } from "@/hooks/use-haston-cart";
import { ApiError } from "@/lib/api-client";
import { useQuery } from "@tanstack/react-query";
import { hastonApi } from "@/lib/haston-api";
import { useHastonProducts } from "@/hooks/use-haston-data";
import { CouponSuggestions } from "@/components/checkout/CouponSuggestions";
import { saveCheckoutCouponSuggestion } from "@/lib/mock-commerce";

export const Route = createFileRoute("/cart")({
  head: () => ({
    meta: [{ title: "Cart — HASTON" }, { name: "description", content: "Your HASTON bag." }],
  }),
  component: Cart,
});

type CartEntry = {
  id: string | number;
  product: Product;
  quantity?: number;
  qty?: number;
  unitPrice?: number;
  lineTotal?: number;
  variant?: { id?: number; color?: string | null; size?: string | null } | null;
  color?: string;
  size?: string;
};

function Cart() {
  const { user: session, isLoading: sessionLoading } = useCustomerSession();
  const navigate = useNavigate();
  const {
    items: remoteItems,
    isLoading: cartLoading,
    error: remoteError,
    updateQuantity,
    removeItem,
    isMutating,
  } = useHastonCart();
  const [mutationError, setMutationError] = useState<string | null>(null);
  const { data: recommendations = [] } = useHastonProducts();

  const items: CartEntry[] = session ? remoteItems : [];
  const cartKey = items
    .map((item) =>
      JSON.stringify([
        item.id,
        item.product.backendId ?? item.product.id,
        item.product.category,
        item.variant?.id ?? null,
        Number(item.quantity ?? item.qty ?? 0),
        item.unitPrice ?? null,
        item.lineTotal ?? null,
      ]),
    )
    .sort()
    .join(",");
  const totalsQuery = useQuery({
    queryKey: ["haston", "checkout-validation", cartKey],
    queryFn: () => hastonApi.validateCheckout(),
    enabled: Boolean(session) && items.length > 0,
    refetchOnMount: "always",
  });
  const totals = totalsQuery.data;
  const loadError = remoteError ? "Unable to load your bag right now." : null;

  useEffect(() => {
    if (remoteError instanceof ApiError && remoteError.status === 401) {
      clearCustomerSession();
      void navigate({ to: "/login", replace: true });
    }
  }, [navigate, remoteError]);

  return (
    <>
      <PageHero eyebrow="Your bag" title="The bag" breadcrumb={[{ label: "Cart" }]} />
      <section className="mx-auto max-w-[1600px] px-6 py-10 md:px-10">
        {sessionLoading ? (
          <p className="py-9 text-center text-sm text-muted-foreground">Restoring your session...</p>
        ) : session && cartLoading ? (
          <p className="py-9 text-center text-sm text-muted-foreground">Loading your bag...</p>
        ) : loadError ? (
          <p role="alert" className="py-9 text-center text-sm text-destructive">
            {loadError}
          </p>
        ) : !session ? (
          <div className="grid place-items-center py-9 text-center">
            <p className="text-display text-3xl">Sign in to view your bag.</p>
            <LuxeButton to="/login" className="mt-8" arrow>
              Sign in
            </LuxeButton>
          </div>
        ) : items.length === 0 ? (
          <div className="grid place-items-center py-9 text-center">
            <p className="text-display text-3xl">Your bag is empty.</p>
            <LuxeButton to="/collections" className="mt-8" arrow>
              Continue shopping
            </LuxeButton>
          </div>
        ) : (
          <div className="grid gap-7 lg:grid-cols-[1fr_420px]">
            <div>
              <div className="hairline pb-4 text-[10px] uppercase tracking-[0.28em] text-muted-foreground">
                <div className="grid grid-cols-[100px_1fr_auto] gap-4 md:grid-cols-[120px_1fr_120px_80px]">
                  <span>Item</span>
                  <span></span>
                  <span className="hidden text-center md:inline">Quantity</span>
                  <span className="hidden text-right md:inline">Price</span>
                </div>
              </div>
              <AnimatePresence initial={false}>
                {items.map((item) => {
                  const product = item.product;
                  const quantity = session ? Number(item.quantity ?? 0) : Number(item.qty ?? 0);
                  const variant = session
                    ? item.variant
                    : { color: item.color ?? "Selected", size: item.size ?? "Standard" };
                  const lineTotal = session
                    ? Number(item.lineTotal ?? product.price * quantity)
                    : product.price * quantity;
                  return (
                    <motion.div
                      key={item.id}
                      layout
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, x: -40 }}
                      className="grid grid-cols-[100px_1fr_auto] items-center gap-4 border-b border-border py-6 md:grid-cols-[120px_1fr_120px_80px]"
                    >
                      <Link
                        to="/product/$slug"
                        params={{ slug: product.slug }}
                        className="block overflow-hidden rounded"
                      >
                        <img
                          src={product.image}
                          alt={product.name}
                          className="aspect-[4/5] w-full object-cover"
                        />
                      </Link>
                      <div className="min-w-0">
                        <Link
                          to="/product/$slug"
                          params={{ slug: product.slug }}
                          className="text-display text-lg"
                        >
                          {product.name}
                        </Link>
                        <p className="mt-1 text-[11px] uppercase tracking-[0.24em] text-muted-foreground">
                          {variant?.color || "Selected"} · Size {variant?.size || "Standard"}
                        </p>
                        <button
                          onClick={() =>
                            removeItem(Number(item.id)).catch(() =>
                              setMutationError("Unable to remove this item from your bag."),
                            )
                          }
                          disabled={Boolean(session) && isMutating}
                          className="mt-3 inline-flex items-center gap-1 text-[10px] uppercase tracking-[0.24em] text-muted-foreground transition-colors hover:text-destructive"
                        >
                          <X className="h-3 w-3" /> Remove
                        </button>
                      </div>
                      <div className="flex items-center gap-1 justify-self-center rounded-full border border-border p-1">
                        <button
                          onClick={() =>
                            (quantity <= 1
                              ? removeItem(Number(item.id))
                              : updateQuantity({
                                  id: Number(item.id),
                                  quantity: quantity - 1,
                                })
                            ).catch(() => setMutationError("Unable to update this item."))
                          }
                          disabled={Boolean(session) && isMutating}
                          className="grid h-8 w-8 place-items-center rounded-full hover:bg-muted"
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span className="w-7 text-center text-sm">{quantity}</span>
                        <button
                          onClick={() =>
                            updateQuantity({ id: Number(item.id), quantity: quantity + 1 }).catch(() =>
                              setMutationError("Unable to update this item."),
                            )
                          }
                          disabled={Boolean(session) && isMutating}
                          className="grid h-8 w-8 place-items-center rounded-full hover:bg-muted"
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                      <p className="text-right text-sm font-medium">{inr(lineTotal)}</p>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            </div>

            <aside className="md:sticky md:top-32 md:self-start">
              <div className="rounded-md border border-border bg-card p-8 soft-shadow">
                <p className="text-eyebrow">Order summary</p>
                <div className="mt-6 space-y-3 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Subtotal</span>
                    <span>{totals ? inr(totals.subtotal) : "Calculated at checkout"}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Shipping</span>
                    <span>{totals ? (totals.shipping === 0 ? "Complimentary" : inr(totals.shipping)) : "Calculated at checkout"}</span>
                  </div>
                </div>
                <div className="mt-6 hairline pt-6">
                  <div className="flex justify-between text-lg">
                    <span className="text-display">Total</span>
                    <span className="font-medium">{totals ? inr(totals.total) : "Calculated at checkout"}</span>
                  </div>
                </div>

                <CouponSuggestions
                  cartKey={cartKey}
                  userId={session.id}
                  onApply={(couponCode) => {
                    saveCheckoutCouponSuggestion(couponCode);
                    void navigate({ to: "/checkout" });
                  }}
                />

                <LuxeButton to="/checkout" className="mt-6 w-full" arrow>
                  Checkout securely
                </LuxeButton>

                <p className="mt-6 flex items-center gap-2 text-[10px] uppercase tracking-[0.24em] text-muted-foreground">
                  <ShieldCheck className="h-4 w-4" /> Secure encrypted checkout
                </p>
                {mutationError && (
                  <p role="alert" className="mt-3 text-xs text-destructive">
                    {mutationError}
                  </p>
                )}
              </div>
            </aside>
          </div>
        )}

        <div className="mt-6">
          <SectionHeader eyebrow="Complete the look" title="You may also like." />
          <div className="mt-6 grid grid-cols-1 gap-x-6 gap-y-14 sm:grid-cols-2 lg:grid-cols-4">
            {recommendations.slice(0, 4).map((p, i) => (
              <ProductCard key={p.id} product={p} index={i} />
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
