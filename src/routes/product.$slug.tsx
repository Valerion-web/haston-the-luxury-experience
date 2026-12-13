import { createFileRoute, Link, notFound, useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { inr, type Product } from "@/lib/haston-data";
import { motion, useReducedMotion } from "framer-motion";
import {
  Check,
  Heart,
  ShoppingBag,
  Truck,
  RefreshCw,
  ShieldCheck,
  ChevronDown,
  Star,
  Minus,
  Plus,
} from "lucide-react";
import { LuxeButton } from "@/components/ui-haston/LuxeButton";
import { ProductCard } from "@/components/ui-haston/ProductCard";
import { SectionHeader } from "@/components/ui-haston/SectionHeader";
import { hastonApi } from "@/lib/haston-api";
import { clearCustomerSession, useCustomerSession } from "@/hooks/use-customer-session";
import { useHastonProduct, useHastonProducts } from "@/hooks/use-haston-data";
import { useHastonWishlist } from "@/hooks/use-haston-wishlist";
import { useHastonCart } from "@/hooks/use-haston-cart";
import { ApiError } from "@/lib/api-client";

export const Route = createFileRoute("/product/$slug")({
  head: () => ({
    meta: [
      { title: "Product — HASTON" },
      { name: "description", content: "HASTON product." },
    ],
  }),
  loader: async ({ params }) => {
    try {
      return { product: await hastonApi.productBySlug(params.slug) };
    } catch {
      throw notFound();
    }
  },
  component: PDP,
});

function PDP() {
  const reduceMotion = useReducedMotion();
  const { product } = Route.useLoaderData() as {
    product: Product;
  };
  const [imgIdx, setImgIdx] = useState(0);
  const [color, setColor] = useState(0);
  const [size, setSize] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>("details");
  const [actionError, setActionError] = useState<string | null>(null);
  const addRequestLock = useRef(false);
  const quantityUpdateLock = useRef(false);
  const { user: session, isLoading: sessionLoading } = useCustomerSession();
  const navigate = useNavigate();
  const { data: resolvedProduct, isLoading: resolvingProduct } = useHastonProduct(product.slug);
  const { data: backendProducts = [] } = useHastonProducts();
  const { isWishlisted, toggle, isPending } = useHastonWishlist();
  const {
    items: cartItems,
    isLoading: cartLoading,
    isFetching: cartFetching,
    error: cartError,
    refetch: refetchCart,
    addItem,
    updateQuantity,
    removeItem,
    isAdding,
    isMutating,
  } = useHastonCart();
  const backendId = product.backendId ?? resolvedProduct?.backendId;
  const wished = isWishlisted(backendId);
  const selectedColor = product.colors[color];
  const selectedVariant = product.variants?.find(
    (variant) => variant.color === selectedColor?.name && variant.size === size,
  );
  const hasVariants = Boolean(product.variants?.length);
  const selectedCartItem =
    backendId !== undefined && (!hasVariants || selectedVariant)
      ? cartItems.find(
          (item) =>
            item.product.backendId === backendId &&
            (item.variant?.id ?? null) === (selectedVariant?.id ?? null),
        )
      : undefined;
  const stockLimit =
    selectedCartItem?.availableQuantity ?? selectedVariant?.quantityOnHand;
  const cartUnavailable = Boolean(session) && Boolean(cartError);

  const gallery = [product.image, product.hoverImage, product.image, product.hoverImage];
  const related = Array.from(
    backendProducts.filter((p) => p.category === product.category && p.id !== product.id),
  ).slice(0, 5);
  const completeTheLook = backendProducts.filter(
    (p) => p.category !== product.category && p.id !== product.id,
  ).slice(0, 3);
  const recentlyViewed = backendProducts.filter((p) => p.id !== product.id).slice(-5).reverse();

  const toggleProductWishlist = async () => {
    setActionError(null);
    if (!session) {
      await navigate({ to: "/login" });
      return;
    }
    if (backendId === undefined || isPending) return;
    try {
      await toggle(backendId);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        clearCustomerSession();
        await navigate({ to: "/login" });
        return;
      }
      setActionError("Unable to update your wishlist.");
    }
  };

  const buyNow = async () => {
    setActionError(null);
    if (!session) {
      setActionError("Please sign in to add items to your bag.");
      return;
    }
    const requiresSize = product.sizes.length > 0;
    const requiresColor = product.colors.length > 0;
    if (requiresSize && !size) {
      setActionError("Please select a size before adding this piece to your bag.");
      return;
    }
    if (requiresColor && !selectedColor) {
      setActionError("Please select a color before adding this piece to your bag.");
      return;
    }
    if (backendId === undefined) {
      setActionError("This piece is not currently available to add to your bag.");
      return;
    }

    const buyNowVariant = product.variants?.find(
      (variant) =>
        (!requiresColor || variant.color === selectedColor?.name) &&
        (!requiresSize || variant.size === size),
    );
    if ((requiresColor || requiresSize) && !buyNowVariant) {
      setActionError("This color and size combination is unavailable.");
      return;
    }

    try {
      await addItem({
        productId: backendId,
        quantity: 1,
        variantId: buyNowVariant?.id,
      });
      await navigate({ to: "/checkout" });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        clearCustomerSession();
        setActionError("Please sign in to add items to your bag.");
        return;
      }
      setActionError(
        error instanceof Error ? error.message : "Unable to add this piece to your bag",
      );
    }
  };

  const addToBag = async () => {
    if (addRequestLock.current || isAdding) return;
    setActionError(null);
    if (!session) {
      setActionError("Please sign in to add items to your bag.");
      return;
    }
    const requiresSize = product.sizes.length > 0;
    const requiresColor = product.colors.length > 0;
    if (requiresSize && !size) {
      setActionError("Please select a size before adding this piece to your bag.");
      return;
    }
    if (requiresColor && !selectedColor) {
      setActionError("Please select a color before adding this piece to your bag.");
      return;
    }
    if (backendId === undefined) {
      setActionError("This piece is not currently available to add to your bag.");
      return;
    }
    if ((requiresSize || requiresColor || hasVariants) && !selectedVariant) {
      setActionError("This color and size combination is unavailable.");
      return;
    }
    if (selectedVariant?.quantityOnHand !== undefined && selectedVariant.quantityOnHand <= 0) {
      setActionError("This color and size combination is unavailable.");
      return;
    }

    addRequestLock.current = true;
    try {
      await addItem({
        productId: backendId,
        quantity: 1,
        variantId: selectedVariant?.id,
      });
      setActionError("Added to your bag");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        clearCustomerSession();
        setActionError("Please sign in to add items to your bag.");
        return;
      }
      setActionError(
        error instanceof Error ? error.message : "Unable to add this piece to your bag",
      );
    } finally {
      addRequestLock.current = false;
    }
  };

  const updateCartQuantity = async (quantity: number) => {
    if (
      !selectedCartItem ||
      isMutating ||
      quantityUpdateLock.current ||
      (stockLimit !== undefined && quantity > stockLimit)
    ) {
      return;
    }
    quantityUpdateLock.current = true;
    setActionError(null);
    try {
      if (quantity <= 0) {
        await removeItem(selectedCartItem.id);
      } else {
        await updateQuantity({ id: selectedCartItem.id, quantity });
      }
    } catch {
      setActionError("Unable to update this item.");
    } finally {
      quantityUpdateLock.current = false;
    }
  };

  return (
    <>
      <section className="mx-auto max-w-[1600px] px-5 py-6 md:px-8 md:py-8">
        <nav className="mb-5 flex flex-wrap gap-2 text-[9px] uppercase tracking-[0.22em] text-muted-foreground">
          <Link to="/">Home</Link>
          <span>/</span>
          <Link to="/collections">Collections</Link>
          <span>/</span>
          <span className="text-foreground">{product.name}</span>
        </nav>

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[60fr_40fr] lg:gap-12">
          {/* Gallery */}
          <div className="flex flex-col-reverse gap-3 md:flex-row md:gap-4">
            <div className="flex shrink-0 gap-3 md:w-[68px] md:flex-col">
              {gallery.map((src, i) => (
                <button
                  key={i}
                  onClick={() => setImgIdx(i)}
                  aria-label={`View image ${i + 1}`}
                  className={`overflow-hidden rounded-lg border transition-all duration-300 ${
                    imgIdx === i
                      ? "border-sand ring-1 ring-sand"
                      : "border-border/60 opacity-65 hover:opacity-100"
                  }`}
                >
                  <img
                    src={src}
                    alt=""
                    loading="lazy"
                    className="aspect-[4/5] w-16 object-cover md:w-full"
                  />
                </button>
              ))}
            </div>
            <motion.div
              key={imgIdx}
              initial={{ opacity: 0.4, scale: 1.02 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
              className="group relative h-[52vh] max-h-[650px] min-h-[340px] flex-1 self-start overflow-hidden rounded-lg bg-muted soft-shadow md:h-[650px]"
            >
              <img
                src={gallery[imgIdx]}
                alt={product.name}
                className="h-full w-full object-cover transition-transform duration-[1200ms] group-hover:scale-105"
              />
              <div className="absolute left-4 top-4 flex flex-col gap-2">
                {product.isNew && (
                  <span className="rounded-full bg-primary px-3 py-1 text-[9px] uppercase tracking-[0.24em] text-primary-foreground">
                    New
                  </span>
                )}
                {product.isBestseller && (
                  <span className="rounded-full bg-accent px-3 py-1 text-[9px] uppercase tracking-[0.24em] text-accent-foreground">
                    Bestseller
                  </span>
                )}
              </div>
            </motion.div>
          </div>

          {/* Sticky purchase panel */}
          <div className="md:sticky md:top-32 md:self-start">
            <p className="text-[10px] uppercase tracking-[0.32em] text-muted-foreground">
              {product.category}
            </p>
            <h1 className="mt-3 text-display text-4xl leading-[1.05] md:text-3xl">
              {product.name}
            </h1>
            {product.rating !== undefined || product.reviews !== undefined ? (
              <div className="mt-4 flex items-center gap-3">
                <div className="flex">
                  {[...Array(5)].map((_, i) => (
                    <Star
                      key={i}
                      className={`h-4 w-4 ${i < Math.round(product.rating || 0) ? "fill-mustard text-mustard" : "text-border"}`}
                    />
                  ))}
                </div>
                <span className="text-xs text-muted-foreground">
                  {product.reviews !== undefined ? `${product.reviews} reviews` : "Reviews unavailable"}
                </span>
              </div>
            ) : null}
            <div className="mt-6 flex items-baseline gap-3">
              <span className="text-2xl font-medium">{inr(product.price)}</span>
              {product.originalPrice != null && product.originalPrice > product.price && (
                <span className="text-base text-muted-foreground line-through">
                  {inr(product.originalPrice)}
                </span>
              )}
              {product.discountPercent != null && product.discountPercent > 0 && (
                <span className="rounded-full border border-border px-2 py-1 text-[9px] uppercase tracking-[0.2em]">
                  −{product.discountPercent}%
                </span>
              )}
            </div>

            <p className="mt-8 text-sm leading-relaxed text-muted-foreground">
              {product.description}
            </p>

            <div className="mt-6">
              <p className="text-eyebrow">
                Color ·{" "}
                <span className="normal-case tracking-normal text-foreground">
                  {selectedColor?.name || "Available options"}
                </span>
              </p>
              <div className="mt-4 flex gap-3">
                {product.colors.map((c: { name: string; hex: string }, i: number) => (
                  <button
                    key={c.name}
                    onClick={() => setColor(i)}
                    aria-label={c.name}
                    className={`h-10 w-10 rounded-full ring-1 ring-black/10 transition-all ${color === i ? "ring-2 ring-offset-2 ring-primary" : ""}`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>
            </div>

            <div className="mt-8">
              <div className="flex items-center justify-between">
                <p className="text-eyebrow">Size</p>
                <button className="text-[10px] uppercase tracking-[0.28em] underline">
                  Size guide
                </button>
              </div>
              <div className="mt-4 grid grid-cols-4 gap-2 md:grid-cols-5">
                {product.sizes.map((s: string) => (
                  <button
                    key={s}
                    onClick={() => setSize(s)}
                    className={`rounded border py-3 text-xs uppercase tracking-[0.24em] transition-all ${size === s ? "border-primary bg-primary text-primary-foreground" : "border-border hover:border-primary"}`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-8 flex items-center gap-3">
              {selectedCartItem && !cartUnavailable && (
                <div className="flex items-center gap-1 rounded-full border border-border p-1">
                  <button
                    onClick={() => void updateCartQuantity(selectedCartItem.quantity - 1)}
                    disabled={isMutating}
                    className="grid h-9 w-9 place-items-center rounded-full hover:bg-muted disabled:opacity-50"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-8 text-center text-sm">{selectedCartItem.quantity}</span>
                  <button
                    onClick={() => void updateCartQuantity(selectedCartItem.quantity + 1)}
                    disabled={
                      isMutating ||
                      (stockLimit !== undefined && selectedCartItem.quantity >= stockLimit)
                    }
                    className="grid h-9 w-9 place-items-center rounded-full hover:bg-muted disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              <button
                onClick={toggleProductWishlist}
                disabled={sessionLoading || isPending || resolvingProduct || backendId === undefined}
                aria-label={wished ? "Remove from wishlist" : "Add to wishlist"}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full border border-border transition-all hover:scale-105 disabled:cursor-wait disabled:opacity-60"
              >
                <Heart className={`h-4 w-4 ${wished ? "fill-terracotta text-terracotta" : ""}`} />
              </button>
            </div>

            <div className="relative mt-6 flex flex-col gap-3">
              {cartUnavailable ? (
                <div className="flex items-center justify-between gap-3">
                  <p role="alert" className="text-xs text-destructive">
                    Your bag could not be loaded.
                  </p>
                  <button
                    type="button"
                    onClick={() => void refetchCart()}
                    disabled={cartFetching}
                    className="text-xs text-primary underline underline-offset-4 disabled:opacity-50"
                  >
                    {cartFetching ? "Retrying..." : "Retry"}
                  </button>
                </div>
              ) : Boolean(session) && cartLoading ? (
                <LuxeButton variant="solid" className="w-full" disabled>
                  Checking your bag...
                </LuxeButton>
              ) : !selectedCartItem ? (
                <LuxeButton
                  variant="solid"
                  className="w-full"
                  onClick={addToBag}
                  disabled={isAdding || sessionLoading}
                >
                  <ShoppingBag className="mr-2 h-4 w-4 inline" /> Add to bag —{" "}
                  {inr(product.price)}
                </LuxeButton>
              ) : null}
              {actionError === "Added to your bag" && (
                <motion.div
                  role="status"
                  initial={reduceMotion ? false : { opacity: 0, y: 8, scale: 0.97 }}
                  animate={
                    reduceMotion
                      ? { opacity: [1, 1, 0] }
                      : { opacity: [0, 1, 1, 0], y: [8, 0, 0, -4], scale: [0.97, 1, 1, 0.98] }
                  }
                  transition={
                    reduceMotion
                      ? { duration: 2, times: [0, 0.82, 1] }
                      : { duration: 2.1, times: [0, 0.12, 0.8, 1], ease: "easeOut" }
                  }
                  onAnimationComplete={() =>
                    setActionError((message) =>
                      message === "Added to your bag" ? null : message,
                    )
                  }
                  className="pointer-events-none absolute -top-14 left-0 right-0 z-20 flex justify-center"
                >
                  <span className="relative flex max-w-[calc(100vw-2.5rem)] items-center gap-3 overflow-hidden rounded-lg border border-sand/60 bg-navy/95 px-4 py-3 text-white shadow-luxe backdrop-blur-xl">
                    <span className="absolute inset-x-4 top-0 h-px bg-gradient-to-r from-transparent via-sand to-transparent" />
                    <span className="relative grid h-9 w-9 shrink-0 place-items-center rounded-full border border-sand/50 bg-white/10 text-sand shadow-inner">
                      <ShoppingBag className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
                      <span className="absolute -right-0.5 -top-0.5 grid h-3.5 w-3.5 place-items-center rounded-full bg-sand text-navy">
                        <Check className="h-2.5 w-2.5" strokeWidth={2.5} aria-hidden="true" />
                      </span>
                    </span>
                    <span className="whitespace-nowrap font-display text-[11px] uppercase tracking-[0.12em]">
                      Added to Bag
                    </span>
                  </span>
                </motion.div>
              )}
              <LuxeButton
                variant="outline"
                className="w-full"
                onClick={buyNow}
                disabled={isAdding || sessionLoading}
              >
                Buy it now
              </LuxeButton>
              {actionError && actionError !== "Added to your bag" && (
                <p role="status" className="mt-3 text-xs text-destructive">
                  {actionError}
                </p>
              )}
            </div>

            <div className="mt-8 space-y-3 hairline pt-6 text-[11px] uppercase tracking-[0.24em] text-muted-foreground">
              <div className="flex items-center gap-3">
                <Truck className="h-4 w-4" strokeWidth={1.4} /> Free worldwide shipping over ₹15,000
              </div>
              <div className="flex items-center gap-3">
                <RefreshCw className="h-4 w-4" strokeWidth={1.4} /> 30-day returns, free &
                effortless
              </div>
              <div className="flex items-center gap-3">
                <ShieldCheck className="h-4 w-4" strokeWidth={1.4} /> Lifetime alterations in every
                store
              </div>
            </div>

            <div className="mt-6 border-t border-border">
              {[
                {
                  id: "details",
                  title: "Fabric & details",
                  body: "Woven in a single European mill from GOTS-certified fibers. Mother-of-pearl buttons, French seams, and a soft-collar roll finished by hand.",
                },
                {
                  id: "care",
                  title: "Care",
                  body: "Cold hand wash or dry clean. Air dry flat, iron on low. Store folded to preserve shape.",
                },
                {
                  id: "shipping",
                  title: "Shipping & returns",
                  body: "Complimentary worldwide shipping on orders over ₹15,000. Free 30-day returns, no questions asked.",
                },
                ...(product.reviews !== undefined
                  ? [{
                      id: "reviews",
                      title: `Reviews (${product.reviews})`,
                      body: "Reviews are available for this piece.",
                    }]
                  : []),
              ].map((row) => (
                <div key={row.id} className="border-b border-border">
                  <button
                    onClick={() => setOpen(open === row.id ? null : row.id)}
                    className="flex w-full items-center justify-between py-4 text-left text-[11px] uppercase tracking-[0.28em]"
                  >
                    {row.title}
                    <ChevronDown
                      className={`h-4 w-4 transition-transform ${open === row.id ? "rotate-180" : ""}`}
                    />
                  </button>
                  {open === row.id && (
                    <motion.p
                      initial={{ opacity: 0, y: -6 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="pb-6 text-sm leading-relaxed text-muted-foreground"
                    >
                      {row.body}
                    </motion.p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-[1600px] px-5 pb-10 md:px-8 md:pb-12">
        <SectionHeader eyebrow="Also loved" title="You may also like." />
        <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-5">
          {related.map((p, i) => (
            <ProductCard key={p.id} product={p} index={i} />
          ))}
        </div>
      </section>

      <section className="border-t border-border bg-secondary/20">
        <div className="mx-auto max-w-[1600px] px-5 py-10 md:px-8 md:py-12">
          <SectionHeader eyebrow="Styling" title="Complete the look." />
          <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
            {completeTheLook.map((p, i) => (
              <motion.div
                key={p.id}
                initial={{ opacity: 0, y: 28 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: "-60px" }}
                transition={{ duration: 0.8, delay: i * 0.08 }}
              >
                <Link
                  to="/product/$slug"
                  params={{ slug: p.slug }}
                  className="group flex items-center gap-4 rounded-lg border border-border/70 bg-card p-3 transition-shadow duration-500 hover:soft-shadow"
                >
                  <div className="h-24 w-20 shrink-0 overflow-hidden rounded-md">
                    <img
                      src={p.image}
                      alt={p.name}
                      loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-[1100ms] group-hover:scale-110"
                    />
                  </div>
                  <div>
                    <p className="text-[8px] uppercase tracking-[0.22em] text-muted-foreground">
                      {p.category}
                    </p>
                    <p className="mt-1.5 text-display text-[11px] leading-snug">{p.name}</p>
                    <p className="mt-1.5 text-[11px]">{inr(p.price)}</p>
                  </div>
                </Link>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-[1600px] px-5 py-10 md:px-8 md:py-12">
        <SectionHeader eyebrow="Your history" title="Recently viewed." />
        <div className="mt-6 grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-5">
          {recentlyViewed.map((p, i) => (
            <ProductCard key={p.id} product={p} index={i} />
          ))}
        </div>
      </section>
    </>
  );
}
