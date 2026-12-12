import { useEffect, useState } from "react";
import { hastonApi } from "@/lib/haston-api";
import type { SessionUser } from "@/lib/haston-session";

type CustomerSessionState = {
  user: SessionUser | null;
  isLoading: boolean;
  error: unknown;
};

const CUSTOMER_SESSION_EVENT = "haston-customer-session-change";
let sessionState: CustomerSessionState = { user: null, isLoading: true, error: null };
let restoreRequest: Promise<void> | null = null;
let revision = 0;

const publish = (nextState: CustomerSessionState) => {
  sessionState = nextState;
  window.dispatchEvent(new Event(CUSTOMER_SESSION_EVENT));
};

const requireCustomer = (user: SessionUser) => {
  if (user.role !== "CUSTOMER") {
    throw new Error("The Customer session endpoint returned a non-Customer account.");
  }
  return user;
};

export const setCustomerSession = (user: SessionUser) => {
  const customer = requireCustomer(user);
  revision += 1;
  restoreRequest = null;
  publish({ user: customer, isLoading: false, error: null });
};

export const clearCustomerSession = () => {
  revision += 1;
  restoreRequest = null;
  publish({ user: null, isLoading: false, error: null });
};

const restoreCustomerSession = () => {
  if (!sessionState.isLoading || restoreRequest) return restoreRequest ?? Promise.resolve();

  const requestRevision = revision;
  restoreRequest = hastonApi
    .customerProfile()
    .then(({ user }) => {
      if (revision === requestRevision) {
        publish({ user: requireCustomer(user), isLoading: false, error: null });
      }
    })
    .catch((error: unknown) => {
      if (revision === requestRevision) {
        publish({ user: null, isLoading: false, error });
      }
    })
    .finally(() => {
      if (revision === requestRevision) restoreRequest = null;
    });

  return restoreRequest;
};

export const useCustomerSession = () => {
  const [state, setState] = useState(sessionState);

  useEffect(() => {
    const sync = () => setState(sessionState);
    window.addEventListener(CUSTOMER_SESSION_EVENT, sync);
    void restoreCustomerSession();
    return () => window.removeEventListener(CUSTOMER_SESSION_EVENT, sync);
  }, []);

  return state;
};
