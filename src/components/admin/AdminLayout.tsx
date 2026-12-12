import { Link, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { LayoutDashboard, LogOut, Package } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { clearSession } from "@/lib/haston-session";
import { hastonApi } from "@/lib/haston-api";
import { useHastonSession } from "@/hooks/use-haston-session";
import { AdminOrdersView } from "@/components/admin/AdminOrdersView";
import { AdminOrderDetailsView } from "@/components/admin/AdminOrderDetailsView";
import { ShoppingCart, Boxes } from "lucide-react";
import { AdminDashboard } from "@/components/admin/AdminDashboard";
import { AdminProductsView } from "@/components/admin/AdminProductsView";
import { AdminInventoryView } from "@/components/admin/AdminInventoryView";
import { AdminProductDetailsView } from "@/components/admin/AdminProductDetailsView";

export function AdminLayout({ children }: { children?: ReactNode }) {
  const { user: session, isLoading: sessionLoading } = useHastonSession();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [signingOut, setSigningOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");
  const adminRoles = [
    "ADMIN",
    "SUPER_ADMIN",
    "BRAND_MANAGER",
    "INVENTORY_MANAGER",
    "ORDER_MANAGER",
    "MARKETING_MANAGER",
  ];

  useEffect(() => {
    if (sessionLoading) return;
    if (!session) void navigate({ to: "/login", search: { admin: true }, replace: true });
    else if (!adminRoles.includes(session.role)) {
      void navigate({ to: "/account", replace: true });
    }
  }, [navigate, session, sessionLoading]);

  if (sessionLoading || !session || !adminRoles.includes(session.role)) return null;

  const signOut = async () => {
    setSigningOut(true);
    setLogoutError("");
    try {
      await hastonApi.adminLogout();
      clearSession();
      queryClient.removeQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === "haston" && String(queryKey[1]).startsWith("admin"),
      });
      await navigate({ to: "/login", search: { admin: true }, replace: true });
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : "Unable to sign out. Please try again.");
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <div className="min-h-[80vh] bg-secondary/20">
      <div className="mx-auto flex max-w-[1600px] flex-col gap-8 px-6 py-8 md:px-10 lg:flex-row">
        <aside className="w-full shrink-0 lg:w-64">
          <div className="rounded-md border border-border bg-card p-6 soft-shadow lg:sticky lg:top-24">
            <p className="text-display text-xl tracking-[0.2em]">HASTON</p>
            <p className="mt-2 text-[10px] uppercase tracking-[0.28em] text-muted-foreground">
              Admin atelier
            </p>
            <nav className="mt-8 space-y-1">
              <Link
                to="/admin"
                activeOptions={{ exact: true }}
                className="flex items-center gap-3 rounded px-3 py-3 text-[10px] uppercase tracking-[0.22em] transition-colors hover:bg-muted data-[status=active]:bg-primary data-[status=active]:text-primary-foreground"
              >
                <LayoutDashboard className="h-4 w-4" /> Overview
              </Link>
              <Link
                to="/admin/orders"
                className="flex items-center gap-3 rounded px-3 py-3 text-[10px] uppercase tracking-[0.22em] transition-colors hover:bg-muted data-[status=active]:bg-primary data-[status=active]:text-primary-foreground"
              >
                <Package className="h-4 w-4" /> Orders
              </Link>
            </nav>
            <Link
              to="/admin/products"
              className="flex items-center gap-3 rounded px-3 py-3 text-[10px] uppercase tracking-[0.22em] transition-colors hover:bg-muted data-[status=active]:bg-primary data-[status=active]:text-primary-foreground"
            >
              <ShoppingCart className="h-4 w-4" /> Products
            </Link>
            <Link
              to="/admin/inventory"
              className="flex items-center gap-3 rounded px-3 py-3 text-[10px] uppercase tracking-[0.22em] transition-colors hover:bg-muted data-[status=active]:bg-primary data-[status=active]:text-primary-foreground"
            >
              <Boxes className="h-4 w-4" /> Inventory
            </Link>
            <button
              onClick={signOut}
              disabled={signingOut}
              className="mt-8 flex w-full items-center gap-3 rounded px-3 py-3 text-left text-[10px] uppercase tracking-[0.22em] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-wait disabled:opacity-60"
            >
              <LogOut className="h-4 w-4" /> {signingOut ? "Signing out" : "Sign out"}
            </button>
            {logoutError && (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {logoutError}
              </p>
            )}
          </div>
        </aside>
        <main className="min-w-0 flex-1">
          {children ||
            (pathname === "/admin" || pathname === "/admin/" ? (
              <AdminDashboard />
            ) : pathname === "/admin/products" ? (
              <AdminProductsView />
            ) : pathname.startsWith("/admin/products/") ? (
              <AdminProductDetailsView
                productId={
                  pathname.endsWith("/new") ? undefined : Number(pathname.split("/").pop())
                }
              />
            ) : pathname === "/admin/inventory" ? (
              <AdminInventoryView />
            ) : pathname.startsWith("/admin/orders/") ? (
              <AdminOrderDetailsView orderId={Number(pathname.split("/").pop())} />
            ) : pathname === "/admin/orders" ? (
              <AdminOrdersView />
            ) : (
              <Outlet />
            ))}
        </main>
      </div>
    </div>
  );
}
