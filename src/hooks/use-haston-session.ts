import { useEffect, useState } from "react";
import { hastonApi } from "@/lib/haston-api";
import { clearSession, saveSession, type SessionUser } from "@/lib/haston-session";

const ADMIN_ROLES = new Set([
  "ADMIN",
  "SUPER_ADMIN",
  "BRAND_MANAGER",
  "INVENTORY_MANAGER",
  "ORDER_MANAGER",
  "MARKETING_MANAGER",
]);

type AdminSessionState = {
  user: SessionUser | null;
  isLoading: boolean;
};

export const useHastonSession = () => {
  const [state, setState] = useState<AdminSessionState>({ user: null, isLoading: true });

  useEffect(() => {
    let active = true;
    const restore = async () => {
      try {
        const { user } = await hastonApi.adminProfile();
        if (!active) return;
        if (!ADMIN_ROLES.has(user.role)) {
          clearSession();
          setState({ user: null, isLoading: false });
          return;
        }
        saveSession(user);
        setState({ user, isLoading: false });
      } catch {
        if (!active) return;
        clearSession();
        setState({ user: null, isLoading: false });
      }
    };

    window.addEventListener("storage", restore);
    void restore();

    return () => {
      active = false;
      window.removeEventListener("storage", restore);
    };
  }, []);

  return state;
};
