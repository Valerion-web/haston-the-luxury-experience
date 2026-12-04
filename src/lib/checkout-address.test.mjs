import assert from "node:assert/strict";
import test from "node:test";
import {
  CheckoutDefaultAddressConflictError,
  buildCheckoutAddressSnapshot,
  buildSavedAddressInput,
  fillUntouchedCheckoutAddressFields,
  mapSavedAddressToCheckout,
  restoreCheckoutAddressDraft,
  saveCheckoutAddressAsDefault,
} from "./checkout-address.ts";
import { readCheckoutDraft } from "./mock-commerce.ts";

const makeAddress = (overrides = {}) => ({
  id: 8,
  userId: 3,
  label: "Home",
  name: "Asha Devi Rao",
  line1: "14 Garden Road",
  line2: "Apartment 5",
  city: "Jaipur",
  state: "Rajasthan",
  postalCode: "302001",
  country: "India",
  phone: "+91 98765 43210",
  isDefault: false,
  ...overrides,
});

const makeInput = (overrides = {}) => ({
  label: "Home",
  name: "Asha Devi Rao",
  line1: "14 Garden Road",
  line2: "Apartment 5",
  city: "Jaipur",
  state: "Rajasthan",
  postalCode: "302001",
  country: "India",
  phone: "9876543210",
  ...overrides,
});

test("maps saved contact and address fields into checkout without losing line 2", () => {
  assert.deepEqual(mapSavedAddressToCheckout(makeAddress()), {
    firstName: "Asha",
    lastName: "Devi Rao",
    phone: "+91 98765 43210",
    address: "14 Garden Road",
    line2: "Apartment 5",
    city: "Jaipur",
    state: "Rajasthan",
    postalCode: "302001",
    country: "India",
  });
});

test("uses the account name if the saved address has no name", () => {
  const mapped = mapSavedAddressToCheckout(makeAddress({ name: null }), "Asha Devi Rao");

  assert.equal(mapped.firstName, "Asha");
  assert.equal(mapped.lastName, "Devi Rao");
});

test("restores checkout details from the saved draft", () => {
  const draftAddress = {
    name: "Asha Devi Rao",
    email: "asha@example.com",
    phone: "+91 98765 43210",
    line1: "14 Garden Road",
    line2: "Apartment 5",
    city: "Jaipur",
    state: "Rajasthan",
    postalCode: "302001",
    country: "India",
  };

  assert.deepEqual(restoreCheckoutAddressDraft(draftAddress), {
    firstName: "Asha",
    lastName: "Devi Rao",
    email: "asha@example.com",
    phone: "+91 98765 43210",
    address: "14 Garden Road",
    line2: "Apartment 5",
    city: "Jaipur",
    state: "Rajasthan",
    postalCode: "302001",
    country: "India",
  });
});

test("fills only empty draft fields from the default address", () => {
  const draftAddress = {
    ...restoreCheckoutAddressDraft({
      name: "Asha Devi Rao",
      line1: "14 Garden Road",
      city: "Jaipur",
    }),
    state: "",
  };
  const savedDefault = mapSavedAddressToCheckout(makeAddress({ state: "Gujarat" }));

  const result = fillUntouchedCheckoutAddressFields(
    draftAddress,
    savedDefault,
    new Set(),
  );

  assert.equal(result.address, "14 Garden Road");
  assert.equal(result.city, "Jaipur");
  assert.equal(result.state, "Gujarat");
  assert.equal(result.phone, "+91 98765 43210");
});

test("fills only blank fields that the customer has not manually edited", () => {
  const current = {
    ...mapSavedAddressToCheckout(makeAddress()),
    firstName: "Customer's first name",
    city: "",
  };
  const mappedAddress = mapSavedAddressToCheckout(makeAddress({ city: "Udaipur" }));
  const editedFields = new Set(["city"]);

  const result = fillUntouchedCheckoutAddressFields(current, mappedAddress, editedFields);

  assert.equal(result.firstName, "Customer's first name");
  assert.equal(result.city, "");
  assert.equal(result.state, "Rajasthan");
});

test("merges the default into blank fields without mutating or replacing the stored draft", () => {
  const savedDraft = {
    idempotencyKey: "draft-key",
    paymentMethod: "razorpay",
    shippingAddress: {
      name: "Asha Devi Rao",
      email: "asha@example.com",
      phone: "9876543210",
      line1: "14 Garden Road",
      line2: "",
      city: "Jaipur",
      state: "",
      postalCode: "302001",
      country: "India",
    },
  };
  const originalDraft = JSON.parse(JSON.stringify(savedDraft));
  const storageValue = JSON.stringify(savedDraft);
  const storage = new Map([["haston_checkout_draft", storageValue]]);
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
  });

  try {
    const restoredDraft = readCheckoutDraft();
    const restoredDetails = restoreCheckoutAddressDraft(
      restoredDraft.shippingAddress,
      "session@example.com",
    );
    const mergedDetails = fillUntouchedCheckoutAddressFields(
      restoredDetails,
      mapSavedAddressToCheckout(makeAddress({ city: "Udaipur" })),
      new Set(),
    );

    assert.deepEqual(mergedDetails, {
      firstName: "Asha",
      lastName: "Devi Rao",
      email: "asha@example.com",
      phone: "9876543210",
      address: "14 Garden Road",
      line2: "Apartment 5",
      city: "Jaipur",
      state: "Rajasthan",
      postalCode: "302001",
      country: "India",
    });
    assert.deepEqual(readCheckoutDraft(), savedDraft);
    assert.equal(storage.get("haston_checkout_draft"), storageValue);
    assert.deepEqual(savedDraft, originalDraft);
  } finally {
    if (originalStorage) {
      Object.defineProperty(globalThis, "sessionStorage", originalStorage);
    } else {
      delete globalThis.sessionStorage;
    }
  }
});

test("builds a value snapshot with line 2 and session email", () => {
  const details = mapSavedAddressToCheckout(makeAddress());
  const snapshot = buildCheckoutAddressSnapshot(details, "asha@example.com");

  details.address = "A later saved-address edit";

  assert.deepEqual(snapshot, {
    name: "Asha Devi Rao",
    phone: "+91 98765 43210",
    line1: "14 Garden Road",
    line2: "Apartment 5",
    city: "Jaipur",
    state: "Rajasthan",
    postalCode: "302001",
    country: "India",
    email: "asha@example.com",
  });
});

test("continues with the restored and default-filled address snapshot", () => {
  const details = restoreCheckoutAddressDraft(
    { name: "Asha Devi Rao", city: "Jaipur" },
    "asha@example.com",
  );
  const completedDetails = fillUntouchedCheckoutAddressFields(
    details,
    mapSavedAddressToCheckout(makeAddress()),
    new Set(),
  );

  assert.deepEqual(buildCheckoutAddressSnapshot(completedDetails, completedDetails.email), {
    name: "Asha Devi Rao",
    phone: "+91 98765 43210",
    line1: "14 Garden Road",
    line2: "Apartment 5",
    city: "Jaipur",
    state: "Rajasthan",
    postalCode: "302001",
    country: "India",
    email: "asha@example.com",
  });
});

test("creates a first address and explicitly makes it the default", async () => {
  const addresses = [];
  const calls = [];
  const api = {
    addresses: async () => {
      calls.push("addresses");
      return addresses;
    },
    createAddress: async (input) => {
      calls.push("create");
      const created = makeAddress({ ...input, id: 12, isDefault: false });
      addresses.push(created);
      return created;
    },
    updateAddress: async () => {
      calls.push("update");
      throw new Error("unexpected update");
    },
    setDefaultAddress: async (id) => {
      calls.push("set-default");
      addresses.forEach((address) => {
        address.isDefault = address.id === id;
      });
      return addresses.find((address) => address.id === id);
    },
  };

  const result = await saveCheckoutAddressAsDefault(api, makeInput());

  assert.equal(result.id, 12);
  assert.equal(result.isDefault, true);
  assert.deepEqual(calls, ["addresses", "create", "set-default", "addresses"]);
});

test("allows retry after address creation fails without changing checkout values or snapshot", async () => {
  const details = {
    ...mapSavedAddressToCheckout(makeAddress()),
    firstName: "Customer Entered",
    address: "Customer's checkout address",
  };
  const originalDetails = { ...details };
  const snapshot = buildCheckoutAddressSnapshot(details, "asha@example.com");
  const originalSnapshot = { ...snapshot };
  const input = buildSavedAddressInput(details, "Home");
  const addresses = [];
  let createAttempts = 0;
  let defaultAttempts = 0;
  const api = {
    addresses: async () => addresses,
    createAddress: async (addressInput) => {
      createAttempts += 1;
      if (createAttempts === 1) throw new Error("temporary create failure");
      const created = makeAddress({ ...addressInput, id: 41, isDefault: false });
      addresses.push(created);
      return created;
    },
    updateAddress: async () => {
      throw new Error("unexpected update");
    },
    setDefaultAddress: async (id) => {
      defaultAttempts += 1;
      addresses.forEach((address) => {
        address.isDefault = address.id === id;
      });
      return addresses.find((address) => address.id === id);
    },
  };

  await assert.rejects(saveCheckoutAddressAsDefault(api, input), /temporary create failure/);
  assert.equal(addresses.length, 0);
  assert.equal(defaultAttempts, 0);
  assert.deepEqual(details, originalDetails);
  assert.deepEqual(snapshot, originalSnapshot);

  const saved = await saveCheckoutAddressAsDefault(api, input);

  assert.equal(saved.id, 41);
  assert.equal(saved.isDefault, true);
  assert.equal(saved.line1, "Customer's checkout address");
  assert.equal(addresses.length, 1);
  assert.equal(createAttempts, 2);
  assert.equal(defaultAttempts, 1);
  assert.deepEqual(buildCheckoutAddressSnapshot(details, "asha@example.com"), originalSnapshot);
});

test("reuses a created address when setting it as default fails and is retried", async () => {
  const addresses = [];
  let createCalls = 0;
  let defaultCalls = 0;
  const api = {
    addresses: async () => addresses,
    createAddress: async (input) => {
      createCalls += 1;
      const created = makeAddress({ ...input, id: 42, isDefault: false });
      addresses.push(created);
      return created;
    },
    updateAddress: async () => {
      throw new Error("unexpected update");
    },
    setDefaultAddress: async (id) => {
      defaultCalls += 1;
      if (defaultCalls === 1) throw new Error("temporary default failure");
      addresses.forEach((address) => {
        address.isDefault = address.id === id;
      });
      return addresses.find((address) => address.id === id);
    },
  };
  const input = makeInput({ line1: "Retryable Address" });

  await assert.rejects(
    saveCheckoutAddressAsDefault(api, input),
    /temporary default failure/,
  );
  assert.equal(addresses.length, 1);
  assert.equal(addresses[0].isDefault, false);

  const saved = await saveCheckoutAddressAsDefault(api, input);

  assert.equal(saved.id, 42);
  assert.equal(saved.isDefault, true);
  assert.equal(saved.line1, "Retryable Address");
  assert.equal(addresses.length, 1);
  assert.equal(createCalls, 1);
  assert.equal(defaultCalls, 2);
});

test("does not report an existing default as updated when the update request fails", async () => {
  const currentDefault = makeAddress({ isDefault: true });
  const originalDefault = { ...currentDefault };
  const addresses = [currentDefault];
  const api = {
    addresses: async () => addresses,
    createAddress: async () => {
      throw new Error("unexpected create");
    },
    updateAddress: async () => {
      throw new Error("temporary update failure");
    },
    setDefaultAddress: async () => {
      throw new Error("unexpected default change");
    },
  };

  await assert.rejects(
    saveCheckoutAddressAsDefault(
      api,
      makeInput({ line1: "Customer's changed address" }),
      true,
    ),
    /temporary update failure/,
  );

  assert.deepEqual(currentDefault, originalDefault);
  assert.equal(currentDefault.line1, "14 Garden Road");
  assert.equal(currentDefault.isDefault, true);
});

test("updates an existing default instead of creating a duplicate", async () => {
  const currentDefault = makeAddress({ isDefault: true });
  const addresses = [currentDefault];
  const calls = [];
  const api = {
    addresses: async () => addresses,
    createAddress: async () => {
      calls.push("create");
      throw new Error("unexpected create");
    },
    updateAddress: async (id, input) => {
      calls.push("update");
      Object.assign(currentDefault, input, { id, isDefault: true });
      return currentDefault;
    },
    setDefaultAddress: async () => {
      calls.push("set-default");
      throw new Error("unexpected default change");
    },
  };
  const updatedInput = makeInput({ line1: "99 New Road" });

  const result = await saveCheckoutAddressAsDefault(api, updatedInput, true);

  assert.equal(result.line1, "99 New Road");
  assert.deepEqual(calls, ["update"]);
});

test("does not overwrite a default that appears after the initial address query", async () => {
  const appearedDefault = makeAddress({ id: 21, line1: "New Default Road", isDefault: true });
  const calls = [];
  const api = {
    addresses: async () => {
      calls.push("addresses");
      return [appearedDefault];
    },
    createAddress: async () => {
      calls.push("create");
      throw new Error("unexpected create");
    },
    updateAddress: async () => {
      calls.push("update");
      throw new Error("unexpected update");
    },
    setDefaultAddress: async () => {
      calls.push("set-default");
      throw new Error("unexpected default change");
    },
  };

  await assert.rejects(
    saveCheckoutAddressAsDefault(api, makeInput({ line1: "Customer's New Address" })),
    CheckoutDefaultAddressConflictError,
  );
  assert.deepEqual(calls, ["addresses"]);
  assert.equal(appearedDefault.line1, "New Default Road");
  assert.equal(appearedDefault.isDefault, true);
});

test("persists explicit formatting edits to the saved default", async () => {
  const currentDefault = makeAddress({ isDefault: true });
  const addresses = [currentDefault];
  const api = {
    addresses: async () => addresses,
    createAddress: async () => {
      throw new Error("unexpected create");
    },
    updateAddress: async (id, input) => {
      Object.assign(currentDefault, input, { id, isDefault: true });
      return currentDefault;
    },
    setDefaultAddress: async () => {
      throw new Error("unexpected default change");
    },
  };
  const updatedInput = makeInput({ line1: "14 GARDEN ROAD" });

  const result = await saveCheckoutAddressAsDefault(api, updatedInput, true);

  assert.equal(result.line1, "14 GARDEN ROAD");
});

test("reuses a matching saved address and does not create another", async () => {
  const existing = makeAddress({ line1: " 14  GARDEN ROAD ", phone: "98765-43210" });
  const addresses = [existing];
  const calls = [];
  const api = {
    addresses: async () => addresses,
    createAddress: async () => {
      calls.push("create");
      throw new Error("unexpected create");
    },
    updateAddress: async () => {
      calls.push("update");
      throw new Error("unexpected update");
    },
    setDefaultAddress: async (id) => {
      calls.push("set-default");
      existing.isDefault = id === existing.id;
      return existing;
    },
  };

  const result = await saveCheckoutAddressAsDefault(api, makeInput());

  assert.equal(result.id, existing.id);
  assert.deepEqual(calls, ["set-default"]);
});

test("converts optional empty line 2 into the existing API's nullable input", () => {
  const details = mapSavedAddressToCheckout(makeAddress({ line2: null }));
  assert.equal(buildSavedAddressInput(details, " Home ").line2, null);
});
