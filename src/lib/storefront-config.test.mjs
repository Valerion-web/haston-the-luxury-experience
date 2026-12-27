import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import ts from "typescript";

const configSource = await readFile(new URL("./storefront-config.ts", import.meta.url), "utf8");
const paymentRouteSource = await readFile(new URL("../routes/payment.tsx", import.meta.url), "utf8");
const { outputText, diagnostics = [] } = ts.transpileModule(configSource, {
  reportDiagnostics: true,
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
const errors = diagnostics.filter(
  (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
);
assert.equal(
  errors.length,
  0,
  `TypeScript transpilation failed:\n${errors
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))
    .join("\n")}`,
);
const {
  isCodAvailable,
  paymentMethodAfterStorefrontConfigRefresh,
  submitCodIfAvailable,
} = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const codEnabled = { codEnabled: true };
const idle = { isFetching: false, isError: false };

test("cached enabled configuration is hidden while refreshing without resetting COD selection", () => {
  const refreshing = { isFetching: true, isError: false };

  assert.equal(isCodAvailable(codEnabled, refreshing), false);
  assert.equal(
    paymentMethodAfterStorefrontConfigRefresh("cod", codEnabled, refreshing),
    "cod",
  );
});

test("enabled configuration after refresh makes COD available and preserves selection", () => {
  assert.equal(isCodAvailable(codEnabled, idle), true);
  assert.equal(paymentMethodAfterStorefrontConfigRefresh("cod", codEnabled, idle), "cod");
});

test("disabled configuration hides COD and selects Razorpay", () => {
  const config = { codEnabled: false };

  assert.equal(isCodAvailable(config, idle), false);
  assert.equal(paymentMethodAfterStorefrontConfigRefresh("cod", config, idle), "razorpay");
});

test("failed and invalid configurations hide COD and select Razorpay", () => {
  const failed = { isFetching: false, isError: true };
  const invalidConfig = { codEnabled: "true" };

  assert.equal(isCodAvailable(codEnabled, failed), false);
  assert.equal(paymentMethodAfterStorefrontConfigRefresh("cod", codEnabled, failed), "razorpay");
  assert.equal(isCodAvailable(invalidConfig, idle), false);
  assert.equal(
    paymentMethodAfterStorefrontConfigRefresh("cod", invalidConfig, idle),
    "razorpay",
  );
});

test("submission guard never calls createCodOrder unless a fresh config confirms COD enabled", async () => {
  const unavailableResponses = [
    { data: { codEnabled: false }, isError: false },
    { data: codEnabled, isError: true },
    { data: { codEnabled: "true" }, isError: false },
  ];

  for (const response of unavailableResponses) {
    let createCodOrderCalls = 0;
    const result = await submitCodIfAvailable(
      async () => response,
      async () => {
        createCodOrderCalls += 1;
        return { orderId: 42 };
      },
    );

    assert.deepEqual(result, { allowed: false });
    assert.equal(createCodOrderCalls, 0);
  }
});

test("enabled fresh config allows the existing COD order callback", async () => {
  let refetchCalls = 0;
  let createCodOrderCalls = 0;
  const result = await submitCodIfAvailable(
    async () => {
      refetchCalls += 1;
      return { data: codEnabled, isError: false };
    },
    async () => {
      createCodOrderCalls += 1;
      return { orderId: 42 };
    },
  );

  assert.deepEqual(result, { allowed: true, result: { orderId: 42 } });
  assert.equal(refetchCalls, 1);
  assert.equal(createCodOrderCalls, 1);
  assert.match(paymentRouteSource, /paymentMethodAfterStorefrontConfigRefresh\(/);
  assert.match(paymentRouteSource, /refetchInterval: 30_000/);
  assert.match(
    paymentRouteSource,
    /submitCodIfAvailable\(\s*\(\)\s*=>\s*storefrontConfigQuery\.refetch\(\)/,
  );
  assert.match(paymentRouteSource, /submitCodIfAvailable\(/);
  assert.match(paymentRouteSource, /return hastonApi\.createCodOrder\(/);
});
