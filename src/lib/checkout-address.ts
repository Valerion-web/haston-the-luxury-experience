import type { SavedAddress, SavedAddressInput } from "./haston-api.ts";

export type CheckoutAddressDetails = {
  firstName: string;
  lastName: string;
  phone: string;
  address: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
};

export type CheckoutAddressApi = {
  addresses: () => Promise<SavedAddress[]>;
  createAddress: (address: SavedAddressInput) => Promise<SavedAddress>;
  updateAddress: (id: number, address: Partial<SavedAddressInput>) => Promise<SavedAddress>;
  setDefaultAddress: (id: number) => Promise<SavedAddress>;
};

export class CheckoutDefaultAddressConflictError extends Error {
  constructor() {
    super(
      "A default saved address was added while you were checking out. Your entered details are unchanged.",
    );
    this.name = "CheckoutDefaultAddressConflictError";
  }
}

export function splitAddressName(name: string | null | undefined) {
  const trimmedName = name?.trim() || "";
  const separator = trimmedName.search(/\s/);
  if (separator === -1) return { firstName: trimmedName, lastName: "" };

  return {
    firstName: trimmedName.slice(0, separator),
    lastName: trimmedName.slice(separator).trim(),
  };
}

export function restoreCheckoutAddressDraft(
  address: Record<string, string> | undefined,
  fallbackEmail = "",
): CheckoutAddressDetails & { email: string } {
  return {
    ...splitAddressName(address?.name),
    phone: address?.phone ?? "",
    address: address?.line1 ?? "",
    line2: address?.line2 ?? "",
    city: address?.city ?? "",
    state: address?.state ?? "",
    postalCode: address?.postalCode ?? "",
    country: address?.country ?? "",
    email: address?.email ?? fallbackEmail,
  };
}

export function mapSavedAddressToCheckout(
  address: SavedAddress,
  fallbackName = "",
): CheckoutAddressDetails {
  return {
    ...splitAddressName(address.name || fallbackName),
    phone: address.phone || "",
    address: address.line1,
    line2: address.line2 || "",
    city: address.city,
    state: address.state,
    postalCode: address.postalCode,
    country: address.country,
  };
}

export function fillUntouchedCheckoutAddressFields<T extends CheckoutAddressDetails>(
  current: T,
  mappedAddress: CheckoutAddressDetails,
  editedFields: ReadonlySet<keyof CheckoutAddressDetails>,
): T {
  const next = { ...current };
  for (const field of [
    "firstName",
    "lastName",
    "phone",
    "address",
    "line2",
    "city",
    "state",
    "postalCode",
    "country",
  ] as const) {
    if (!editedFields.has(field) && !current[field].trim()) {
      next[field] = mappedAddress[field];
    }
  }
  return next;
}

export function buildSavedAddressInput(
  details: CheckoutAddressDetails,
  label: string,
): SavedAddressInput {
  return {
    label: label.trim(),
    name: `${details.firstName.trim()} ${details.lastName.trim()}`.trim(),
    line1: details.address.trim(),
    line2: details.line2.trim() || null,
    city: details.city.trim(),
    state: details.state.trim(),
    postalCode: details.postalCode.trim(),
    country: details.country.trim(),
    phone: details.phone.trim() || null,
  };
}

export function buildCheckoutAddressSnapshot(details: CheckoutAddressDetails, email: string) {
  return {
    name: `${details.firstName.trim()} ${details.lastName.trim()}`.trim(),
    phone: details.phone.trim(),
    line1: details.address.trim(),
    line2: details.line2.trim(),
    city: details.city.trim(),
    state: details.state.trim(),
    postalCode: details.postalCode.trim(),
    country: details.country.trim(),
    email: email.trim(),
  };
}

const normalizeAddressValue = (value: string | null | undefined) =>
  (value || "").trim().replace(/\s+/g, " ").toLocaleLowerCase();

const normalizePhone = (value: string | null | undefined) =>
  (value || "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");

export function findMatchingSavedAddress(
  addresses: SavedAddress[],
  input: SavedAddressInput,
): SavedAddress | undefined {
  return addresses.find(
    (address) =>
      normalizeAddressValue(address.name) === normalizeAddressValue(input.name) &&
      normalizeAddressValue(address.line1) === normalizeAddressValue(input.line1) &&
      normalizeAddressValue(address.line2) === normalizeAddressValue(input.line2) &&
      normalizeAddressValue(address.city) === normalizeAddressValue(input.city) &&
      normalizeAddressValue(address.state) === normalizeAddressValue(input.state) &&
      normalizeAddressValue(address.postalCode) === normalizeAddressValue(input.postalCode) &&
      normalizeAddressValue(address.country) === normalizeAddressValue(input.country) &&
      normalizePhone(address.phone) === normalizePhone(input.phone),
  );
}

const matchesAddressExactly = (address: SavedAddress, input: SavedAddressInput) =>
  address.name === input.name &&
  address.line1 === input.line1 &&
  (address.line2 || null) === (input.line2 || null) &&
  address.city === input.city &&
  address.state === input.state &&
  address.postalCode === input.postalCode &&
  address.country === input.country &&
  (address.phone || null) === (input.phone || null);

export async function saveCheckoutAddressAsDefault(
  api: CheckoutAddressApi,
  input: SavedAddressInput,
  updateExistingDefault = false,
): Promise<SavedAddress> {
  const addresses = await api.addresses();
  const currentDefault = addresses.find((address) => address.isDefault);
  const matchingAddress = findMatchingSavedAddress(addresses, input);
  let targetAddress: SavedAddress;

  if (currentDefault && !updateExistingDefault) {
    if (!matchingAddress || matchingAddress.id !== currentDefault.id) {
      throw new CheckoutDefaultAddressConflictError();
    }
    targetAddress = currentDefault;
  } else if (
    updateExistingDefault &&
    currentDefault &&
    matchesAddressExactly(currentDefault, input)
  ) {
    targetAddress = currentDefault;
  } else if (updateExistingDefault && currentDefault) {
    const addressToUpdate =
      matchingAddress && matchingAddress.id !== currentDefault.id
        ? matchingAddress
        : currentDefault;
    targetAddress = await api.updateAddress(addressToUpdate.id, {
      ...input,
      label: addressToUpdate.label,
    });
  } else if (matchingAddress) {
    targetAddress = matchingAddress;
  } else {
    targetAddress = await api.createAddress(input);
  }

  if (!targetAddress.isDefault) await api.setDefaultAddress(targetAddress.id);

  const persistedAddresses = await api.addresses();
  const defaults = persistedAddresses.filter((address) => address.isDefault);
  if (defaults.length !== 1 || defaults[0].id !== targetAddress.id) {
    throw new Error("The server did not confirm this address as the only default.");
  }

  return defaults[0];
}
