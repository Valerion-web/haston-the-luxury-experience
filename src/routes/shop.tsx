import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { SlidersHorizontal, X } from "lucide-react";
import { PageHero } from "@/components/ui-haston/PageHero";
import { ProductCard } from "@/components/ui-haston/ProductCard";
import { IMG } from "@/lib/haston-data";
import { useHastonCategories, useHastonProducts } from "@/hooks/use-haston-data";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import type { Product } from "@/lib/haston-data";

export const Route = createFileRoute("/shop")({
  head: () => ({
    meta: [
      { title: "Shop — HASTON" },
      { name: "description", content: "Shop the complete HASTON collection." },
    ],
  }),
  component: ShopPage,
});

type ShopSort =
  "Featured" | "Newest" | "Price: Low to High" | "Price: High to Low" | "Discount: High to Low";
type ShopFilters = {
  priceBands: string[];
  minPrice: string;
  maxPrice: string;
  sizes: string[];
  colors: string[];
  fittings: string[];
  materials: string[];
  categories: string[];
  discounts: number[];
  sort: ShopSort;
};
type StringFilterKey = "priceBands" | "sizes" | "colors" | "fittings" | "materials" | "categories";

const PRICE_BANDS = [
  { id: "200-499", label: "₹200–₹499", min: 200, max: 499 },
  { id: "500-999", label: "₹500–₹999", min: 500, max: 999 },
  { id: "1000-1999", label: "₹1,000–₹1,999", min: 1000, max: 1999 },
  { id: "2000-2999", label: "₹2,000–₹2,999", min: 2000, max: 2999 },
  { id: "3000-plus", label: "₹3,000 and above", min: 3000, max: null },
];

const SIZE_OPTIONS = ["XS", "S", "M", "L", "XL", "XXL", "XXXL"];

const COLOR_OPTIONS = [
  { name: "Black", swatch: "#171717" },
  { name: "White", swatch: "#FFFFFF" },
  { name: "Cream", swatch: "#F4EBD0" },
  { name: "Beige", swatch: "#D8C8B2" },
  { name: "Brown", swatch: "#795548" },
  { name: "Tan", swatch: "#C19A6B" },
  { name: "Grey", swatch: "#9E9E9E" },
  { name: "Charcoal", swatch: "#424242" },
  { name: "Navy", swatch: "#0E1A2B" },
  { name: "Blue", swatch: "#2563EB" },
  { name: "Sky Blue", swatch: "#87CEEB" },
  { name: "Green", swatch: "#228B22" },
  { name: "Olive", swatch: "#55684E" },
  { name: "Sage", swatch: "#9CAF88" },
  { name: "Red", swatch: "#DC2626" },
  { name: "Maroon", swatch: "#800000" },
  { name: "Pink", swatch: "#EC4899" },
  { name: "Purple", swatch: "#800080" },
  { name: "Lavender", swatch: "#B9A7E6" },
  { name: "Yellow", swatch: "#FACC15" },
  { name: "Mustard", swatch: "#D4A017" },
  { name: "Orange", swatch: "#F97316" },
];

const FITTING_OPTIONS = [
  "Slim Fit",
  "Regular Fit",
  "Relaxed Fit",
  "Oversized Fit",
  "Comfort Fit",
  "Straight Fit",
  "Tapered Fit",
  "Skinny Fit",
  "Wide-Leg Fit",
];

const DISCOUNT_OPTIONS = [10, 20, 30, 40, 50];
const SORT_OPTIONS: ShopSort[] = [
  "Featured",
  "Newest",
  "Price: Low to High",
  "Price: High to Low",
  "Discount: High to Low",
];

const createEmptyFilters = (): ShopFilters => ({
  priceBands: [],
  minPrice: "",
  maxPrice: "",
  sizes: [],
  colors: [],
  fittings: [],
  materials: [],
  categories: [],
  discounts: [],
  sort: "Featured",
});

const cloneFilters = (filters: ShopFilters): ShopFilters => ({
  ...filters,
  priceBands: [...filters.priceBands],
  sizes: [...filters.sizes],
  colors: [...filters.colors],
  fittings: [...filters.fittings],
  materials: [...filters.materials],
  categories: [...filters.categories],
  discounts: [...filters.discounts],
});

const normalizeFacet = (value: string | null | undefined) =>
  (value || "").trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ");

const parsePriceBound = (value: string): number | null => {
  if (!value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

const isInvalidPriceBound = (value: string) => {
  if (!value.trim()) return false;
  const parsed = Number(value);
  return !Number.isFinite(parsed) || parsed < 0;
};

function filterProducts(products: Product[], filters: ShopFilters) {
  const selectedSizes = new Set(filters.sizes.map(normalizeFacet));
  const selectedColors = new Set(filters.colors.map(normalizeFacet));
  const selectedFittings = new Set(filters.fittings.map(normalizeFacet));
  const selectedMaterials = new Set(filters.materials.map(normalizeFacet));
  const selectedCategories = new Set(filters.categories.map(normalizeFacet));
  const minimum = parsePriceBound(filters.minPrice);
  const maximum = parsePriceBound(filters.maxPrice);

  const filtered = products.filter((product) => {
    if (
      filters.priceBands.length > 0 &&
      !filters.priceBands.some((id) => {
        const band = PRICE_BANDS.find((option) => option.id === id);
        return Boolean(
          band && product.price >= band.min && (band.max === null || product.price <= band.max),
        );
      })
    ) {
      return false;
    }
    if (minimum !== null && product.price < minimum) return false;
    if (maximum !== null && product.price > maximum) return false;

    const productSizes = [
      ...product.sizes,
      ...(product.variants || []).map((variant) => variant.size || ""),
    ].map(normalizeFacet);
    if (selectedSizes.size && !productSizes.some((size) => selectedSizes.has(size))) return false;

    const productColors = [
      ...product.colors.map((color) => color.name),
      ...(product.variants || []).map((variant) => variant.color || ""),
    ].map(normalizeFacet);
    if (selectedColors.size && !productColors.some((color) => selectedColors.has(color)))
      return false;

    if (selectedFittings.size && !selectedFittings.has(normalizeFacet(product.fitting)))
      return false;
    if (selectedMaterials.size && !selectedMaterials.has(normalizeFacet(product.material)))
      return false;
    if (selectedCategories.size && !selectedCategories.has(normalizeFacet(product.category)))
      return false;
    if (
      filters.discounts.length > 0 &&
      !filters.discounts.some(
        (minimumDiscount) => (product.discountPercent ?? -1) >= minimumDiscount,
      )
    ) {
      return false;
    }
    return true;
  });

  switch (filters.sort) {
    case "Newest":
      filtered.sort((a, b) => {
        const aDate = Date.parse(a.createdAt || "");
        const bDate = Date.parse(b.createdAt || "");
        const aValid = Number.isFinite(aDate);
        const bValid = Number.isFinite(bDate);
        if (aValid && bValid) return bDate - aDate;
        if (aValid) return -1;
        if (bValid) return 1;
        return 0;
      });
      break;
    case "Price: Low to High":
      filtered.sort((a, b) => a.price - b.price);
      break;
    case "Price: High to Low":
      filtered.sort((a, b) => b.price - a.price);
      break;
    case "Discount: High to Low":
      filtered.sort((a, b) => (b.discountPercent ?? -1) - (a.discountPercent ?? -1));
      break;
  }

  return filtered;
}

function FilterSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-3 border-b border-border pb-6">
      <legend className="text-[10px] uppercase tracking-[0.24em] text-muted-foreground">
        {title}
      </legend>
      {children}
    </fieldset>
  );
}

function FilterChoice({
  label,
  checked,
  disabled = false,
  swatch,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  swatch?: string;
  onChange: () => void;
}) {
  return (
    <label
      className={`flex min-h-11 min-w-0 items-center gap-2.5 rounded-sm border border-border px-3 py-2 text-[10px] leading-snug transition-colors ${
        disabled ? "cursor-not-allowed opacity-45" : "cursor-pointer hover:bg-muted/70"
      } ${checked ? "border-primary bg-primary/5" : ""}`}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        className="h-4 w-4 shrink-0 accent-primary"
      />
      {swatch && (
        <span
          aria-hidden="true"
          className="h-5 w-5 shrink-0 rounded-full border border-foreground/15"
          style={{ backgroundColor: swatch }}
        />
      )}
      <span className="min-w-0 break-words text-xs">{label}</span>
    </label>
  );
}

function ShopPage() {
  const { data: products = [], isLoading, error } = useHastonProducts();
  const {
    data: categories = [],
    isLoading: categoriesLoading,
    error: categoriesError,
  } = useHastonCategories();
  const catalog = useMemo(
    () => Array.from(new Map(products.map((product) => [product.id, product])).values()),
    [products],
  );
  const [filterOpen, setFilterOpen] = useState(false);
  const [appliedFilters, setAppliedFilters] = useState<ShopFilters>(createEmptyFilters);
  const [draftFilters, setDraftFilters] = useState<ShopFilters>(createEmptyFilters);

  const availableSizes = useMemo(() => {
    const values = catalog.flatMap((product) => [
      ...product.sizes,
      ...(product.variants || []).map((variant) => variant.size || ""),
    ]);
    return new Set(values.map(normalizeFacet).filter(Boolean));
  }, [catalog]);

  const availableColors = useMemo(() => {
    const colors = new Map<string, { name: string; hex: string }>();
    for (const product of catalog) {
      for (const color of product.colors) {
        const key = normalizeFacet(color.name);
        if (key) colors.set(key, color);
      }
      for (const variant of product.variants || []) {
        const name = variant.color?.trim();
        const key = normalizeFacet(name);
        if (name && key && variant.colorCode) {
          colors.set(key, { name, hex: variant.colorCode });
        }
      }
    }
    return colors;
  }, [catalog]);

  const colorOptions = useMemo(() => {
    const requested = COLOR_OPTIONS.map((option) => {
      const actual = availableColors.get(normalizeFacet(option.name));
      return {
        name: actual?.name || option.name,
        swatch: actual?.hex || option.swatch,
        available: Boolean(actual),
      };
    });
    const requestedNames = new Set(COLOR_OPTIONS.map((option) => normalizeFacet(option.name)));
    const additional = Array.from(availableColors.entries())
      .filter(([name]) => !requestedNames.has(name))
      .map(([, color]) => ({ name: color.name, swatch: color.hex, available: true }));
    return [...requested, ...additional];
  }, [availableColors]);

  const availableFittings = useMemo(
    () => new Set(catalog.map((product) => normalizeFacet(product.fitting)).filter(Boolean)),
    [catalog],
  );
  const materialOptions = useMemo(
    () =>
      Array.from(
        new Set(
          catalog
            .map((product) => product.material?.trim())
            .filter((value): value is string => Boolean(value)),
        ),
      ).sort((a, b) => a.localeCompare(b)),
    [catalog],
  );
  const availableCategories = useMemo(
    () => new Set(catalog.map((product) => normalizeFacet(product.category)).filter(Boolean)),
    [catalog],
  );
  const hasNewestDates = catalog.some((product) =>
    Number.isFinite(Date.parse(product.createdAt || "")),
  );
  const filteredProducts = useMemo(
    () => filterProducts(catalog, appliedFilters),
    [catalog, appliedFilters],
  );
  const draftProductCount = useMemo(
    () => filterProducts(catalog, draftFilters).length,
    [catalog, draftFilters],
  );

  const toggleDraftString = (key: StringFilterKey, value: string) => {
    setDraftFilters((current) => ({
      ...current,
      [key]: current[key].includes(value)
        ? current[key].filter((item) => item !== value)
        : [...current[key], value],
    }));
  };
  const toggleDraftDiscount = (value: number) => {
    setDraftFilters((current) => ({
      ...current,
      discounts: current.discounts.includes(value)
        ? current.discounts.filter((item) => item !== value)
        : [...current.discounts, value],
    }));
  };

  const filterChips: Array<{ key: string; label: string; remove: () => void }> = [];
  const removeStringFilter = (key: StringFilterKey, value: string) => {
    setAppliedFilters((current) => ({
      ...current,
      [key]: current[key].filter((item) => item !== value),
    }));
  };
  for (const id of appliedFilters.priceBands) {
    const band = PRICE_BANDS.find((option) => option.id === id);
    if (band) {
      filterChips.push({
        key: `price-${id}`,
        label: band.label,
        remove: () => removeStringFilter("priceBands", id),
      });
    }
  }
  if (appliedFilters.minPrice || appliedFilters.maxPrice) {
    const minLabel = appliedFilters.minPrice ? `₹${appliedFilters.minPrice}` : "Any";
    const maxLabel = appliedFilters.maxPrice ? `₹${appliedFilters.maxPrice}` : "Any";
    filterChips.push({
      key: "custom-price",
      label: `Custom: ${minLabel}–${maxLabel}`,
      remove: () => setAppliedFilters((current) => ({ ...current, minPrice: "", maxPrice: "" })),
    });
  }
  const addStringChips = (
    key: Exclude<StringFilterKey, "priceBands">,
    values: string[],
    prefix: string,
  ) => {
    for (const value of values) {
      filterChips.push({
        key: `${key}-${value}`,
        label: `${prefix}: ${value}`,
        remove: () => removeStringFilter(key, value),
      });
    }
  };
  addStringChips("sizes", appliedFilters.sizes, "Size");
  addStringChips("colors", appliedFilters.colors, "Color");
  addStringChips("fittings", appliedFilters.fittings, "Fitting");
  addStringChips("materials", appliedFilters.materials, "Material");
  for (const slug of appliedFilters.categories) {
    const category = categories.find((item) => item.slug === slug);
    filterChips.push({
      key: `categories-${slug}`,
      label: `Category: ${category?.name || slug}`,
      remove: () => removeStringFilter("categories", slug),
    });
  }
  for (const discount of appliedFilters.discounts) {
    filterChips.push({
      key: `discount-${discount}`,
      label: `Discount: ${discount}%+`,
      remove: () => toggleAppliedDiscount(discount),
    });
  }
  function toggleAppliedDiscount(value: number) {
    setAppliedFilters((current) => ({
      ...current,
      discounts: current.discounts.filter((item) => item !== value),
    }));
  }

  const minimumDraftPrice = parsePriceBound(draftFilters.minPrice);
  const maximumDraftPrice = parsePriceBound(draftFilters.maxPrice);
  const invalidMinimumPrice = isInvalidPriceBound(draftFilters.minPrice);
  const invalidMaximumPrice = isInvalidPriceBound(draftFilters.maxPrice);
  const invalidPriceRange =
    minimumDraftPrice !== null &&
    maximumDraftPrice !== null &&
    minimumDraftPrice > maximumDraftPrice;
  const invalidCustomPrice = invalidMinimumPrice || invalidMaximumPrice || invalidPriceRange;
  const activeFilterCount = filterChips.length;
  const sizeAvailable = (size: string) => availableSizes.has(normalizeFacet(size));
  const colorAvailable = (name: string) => availableColors.has(normalizeFacet(name));
  const fittingAvailable = (name: string) => availableFittings.has(normalizeFacet(name));
  const categoryAvailable = (name: string) => availableCategories.has(normalizeFacet(name));

  return (
    <>
      <PageHero
        eyebrow="Shop"
        title="The complete HASTON collection."
        description="A considered wardrobe of refined essentials, made for everyday elegance."
        breadcrumb={[{ label: "Shop" }]}
        image={IMG.heroShop}
      />

      <section className="mx-auto max-w-[1600px] px-6 py-8 md:px-10">
        <div className="space-y-4 pb-6 hairline">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Sheet
              open={filterOpen}
              onOpenChange={(open) => {
                if (open) setDraftFilters(cloneFilters(appliedFilters));
                setFilterOpen(open);
              }}
            >
              <SheetTrigger asChild>
                <button
                  type="button"
                  onClick={() => setDraftFilters(cloneFilters(appliedFilters))}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border px-5 text-[10px] uppercase tracking-[0.22em] transition-colors hover:bg-primary hover:text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  <SlidersHorizontal aria-hidden="true" className="h-4 w-4" />
                  FILTER
                  {activeFilterCount > 0 && (
                    <span className="grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1 text-[9px] text-primary-foreground">
                      {activeFilterCount}
                    </span>
                  )}
                </button>
              </SheetTrigger>
              <SheetContent
                side="right"
                aria-describedby="shop-filter-description"
                className="flex h-[100dvh] w-full max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 bg-background p-0 sm:max-w-none lg:w-[30rem] lg:border-l lg:border-border [&>button]:right-5 [&>button]:top-4 [&>button]:grid [&>button]:h-11 [&>button]:w-11 [&>button]:place-items-center [&>button]:rounded-full [&>button]:border [&>button]:border-border [&>button]:bg-background [&>button]:opacity-100"
              >
                <SheetHeader className="shrink-0 border-b border-border px-5 py-5 pr-20 text-left sm:px-7">
                  <SheetTitle className="text-display text-lg font-normal uppercase tracking-[0.16em]">
                    Refine the edit
                  </SheetTitle>
                  <SheetDescription
                    id="shop-filter-description"
                    className="text-xs leading-relaxed"
                  >
                    Select the details that feel right for you.
                  </SheetDescription>
                </SheetHeader>

                <div className="min-h-0 flex-1 space-y-7 overflow-y-auto overscroll-contain px-5 py-6 sm:px-7">
                  <FilterSection title="Price Range">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {PRICE_BANDS.map((band) => (
                        <FilterChoice
                          key={band.id}
                          label={band.label}
                          checked={draftFilters.priceBands.includes(band.id)}
                          onChange={() => toggleDraftString("priceBands", band.id)}
                        />
                      ))}
                    </div>
                    <div className="grid grid-cols-2 gap-3 pt-2">
                      <label className="space-y-1.5 text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                        Minimum
                        <span className="flex min-h-11 items-center gap-2 rounded-sm border border-border px-3 text-foreground">
                          <span aria-hidden="true">₹</span>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            inputMode="numeric"
                            aria-label="Custom minimum price"
                            value={draftFilters.minPrice}
                            onChange={(event) =>
                              setDraftFilters((current) => ({
                                ...current,
                                minPrice: event.target.value,
                              }))
                            }
                            className="w-full min-w-0 bg-transparent text-sm outline-none"
                          />
                        </span>
                      </label>
                      <label className="space-y-1.5 text-[10px] uppercase tracking-[0.16em] text-muted-foreground">
                        Maximum
                        <span className="flex min-h-11 items-center gap-2 rounded-sm border border-border px-3 text-foreground">
                          <span aria-hidden="true">₹</span>
                          <input
                            type="number"
                            min="0"
                            step="1"
                            inputMode="numeric"
                            aria-label="Custom maximum price"
                            value={draftFilters.maxPrice}
                            onChange={(event) =>
                              setDraftFilters((current) => ({
                                ...current,
                                maxPrice: event.target.value,
                              }))
                            }
                            className="w-full min-w-0 bg-transparent text-sm outline-none"
                          />
                        </span>
                      </label>
                    </div>
                    {invalidMinimumPrice && (
                      <p role="alert" className="text-xs text-destructive">
                        Minimum price must be a non-negative number.
                      </p>
                    )}
                    {invalidMaximumPrice && (
                      <p role="alert" className="text-xs text-destructive">
                        Maximum price must be a non-negative number.
                      </p>
                    )}
                    {invalidPriceRange && (
                      <p role="alert" className="text-xs text-destructive">
                        Minimum price must not exceed maximum price.
                      </p>
                    )}
                  </FilterSection>

                  <FilterSection title="Size">
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                      {SIZE_OPTIONS.map((size) => (
                        <FilterChoice
                          key={size}
                          label={size}
                          checked={draftFilters.sizes.includes(size)}
                          disabled={!sizeAvailable(size)}
                          onChange={() => toggleDraftString("sizes", size)}
                        />
                      ))}
                    </div>
                  </FilterSection>

                  <FilterSection title="Color">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {colorOptions.map((color) => (
                        <FilterChoice
                          key={color.name}
                          label={color.name}
                          swatch={color.swatch}
                          checked={draftFilters.colors.includes(color.name)}
                          disabled={!color.available || !colorAvailable(color.name)}
                          onChange={() => toggleDraftString("colors", color.name)}
                        />
                      ))}
                    </div>
                  </FilterSection>

                  <FilterSection title="Fitting">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {FITTING_OPTIONS.map((fitting) => (
                        <FilterChoice
                          key={fitting}
                          label={fitting}
                          checked={draftFilters.fittings.includes(fitting)}
                          disabled={!fittingAvailable(fitting)}
                          onChange={() => toggleDraftString("fittings", fitting)}
                        />
                      ))}
                    </div>
                    {availableFittings.size === 0 && (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        Fitting options will be available when product data includes fitting
                        information.
                      </p>
                    )}
                  </FilterSection>

                  <FilterSection title="Material">
                    {materialOptions.length > 0 ? (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {materialOptions.map((material) => (
                          <FilterChoice
                            key={material}
                            label={material}
                            checked={draftFilters.materials.includes(material)}
                            onChange={() => toggleDraftString("materials", material)}
                          />
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        No material values are available for this collection yet.
                      </p>
                    )}
                  </FilterSection>

                  <FilterSection title="Categories">
                    {categoriesError ? (
                      <p role="alert" className="text-xs leading-relaxed text-destructive">
                        Unable to load categories.
                      </p>
                    ) : categoriesLoading ? (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        Loading categories...
                      </p>
                    ) : categories.length > 0 ? (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {categories.map((category) => (
                          <FilterChoice
                            key={category.slug}
                            label={category.name}
                            checked={draftFilters.categories.includes(category.slug)}
                            disabled={!categoryAvailable(category.slug)}
                            onChange={() => toggleDraftString("categories", category.slug)}
                          />
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        No categories are available.
                      </p>
                    )}
                  </FilterSection>

                  <FilterSection title="Discounts">
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {DISCOUNT_OPTIONS.map((discount) => {
                        const available = catalog.some(
                          (product) => (product.discountPercent ?? -1) >= discount,
                        );
                        return (
                          <FilterChoice
                            key={discount}
                            label={`${discount}% or more`}
                            checked={draftFilters.discounts.includes(discount)}
                            disabled={!available}
                            onChange={() => toggleDraftDiscount(discount)}
                          />
                        );
                      })}
                    </div>
                  </FilterSection>

                  <FilterSection title="Sort By">
                    <label className="sr-only" htmlFor="shop-sort">
                      Sort products
                    </label>
                    <select
                      id="shop-sort"
                      value={draftFilters.sort}
                      onChange={(event) => {
                        const sort = SORT_OPTIONS.find((option) => option === event.target.value);
                        if (sort) setDraftFilters((current) => ({ ...current, sort }));
                      }}
                      className="min-h-11 w-full rounded-sm border border-border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {SORT_OPTIONS.map((sort) => (
                        <option
                          key={sort}
                          value={sort}
                          disabled={sort === "Newest" && !hasNewestDates}
                        >
                          {sort === "Newest" && !hasNewestDates ? "Newest (unavailable)" : sort}
                        </option>
                      ))}
                    </select>
                  </FilterSection>
                </div>

                <div className="sticky bottom-0 z-10 grid shrink-0 grid-cols-2 gap-3 border-t border-border bg-background px-5 pb-[calc(env(safe-area-inset-bottom)+1rem)] pt-4 sm:px-7">
                  <p
                    aria-live="polite"
                    className="col-span-2 text-center text-[10px] uppercase tracking-[0.16em] text-muted-foreground"
                  >
                    {draftProductCount} pieces match
                  </p>
                  <button
                    type="button"
                    onClick={() => setDraftFilters(createEmptyFilters())}
                    className="min-h-12 rounded-full border border-border px-4 text-[10px] uppercase tracking-[0.18em] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Clear All
                  </button>
                  <button
                    type="button"
                    disabled={invalidCustomPrice}
                    onClick={() => {
                      setAppliedFilters(cloneFilters(draftFilters));
                      setFilterOpen(false);
                    }}
                    className="min-h-12 rounded-full bg-primary px-4 text-[10px] uppercase tracking-[0.18em] text-primary-foreground transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    Show Products
                  </button>
                </div>
              </SheetContent>
            </Sheet>

            <p className="text-right text-[10px] uppercase tracking-[0.22em] text-muted-foreground">
              {isLoading ? "Loading..." : `${filteredProducts.length} pieces`}
            </p>
          </div>

          {filterChips.length > 0 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label="Applied filters">
              {filterChips.map((chip) => (
                <button
                  key={chip.key}
                  type="button"
                  onClick={chip.remove}
                  aria-label={`Remove ${chip.label} filter`}
                  className="inline-flex min-h-10 items-center gap-2 rounded-full border border-border px-3 text-[10px] uppercase tracking-[0.12em] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {chip.label}
                  <X aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
              ))}
            </div>
          )}
        </div>

        {error ? (
          <p role="alert" className="py-10 text-center text-sm text-destructive">
            Unable to load the collection.
          </p>
        ) : isLoading ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Loading the collection...
          </p>
        ) : catalog.length === 0 ? (
          <p className="py-10 text-center text-display text-2xl">No pieces are available.</p>
        ) : filteredProducts.length === 0 ? (
          <div className="grid place-items-center py-16 text-center">
            <p className="text-display text-xl sm:text-2xl">No pieces match this edit.</p>
            <p className="mt-2 max-w-sm text-xs leading-relaxed text-muted-foreground">
              Try removing a filter or clearing your selections to see more of the collection.
            </p>
            <button
              type="button"
              onClick={() => setAppliedFilters(createEmptyFilters())}
              className="mt-6 min-h-11 rounded-full border border-border px-5 text-[10px] uppercase tracking-[0.2em] transition-colors hover:bg-primary hover:text-primary-foreground"
            >
              Clear All
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:grid-cols-3 lg:grid-cols-4">
            {filteredProducts.map((product, index) => (
              <ProductCard key={product.id} product={product} index={index} />
            ))}
          </div>
        )}
      </section>
    </>
  );
}
