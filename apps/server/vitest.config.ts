import { defineConfig } from "vitest/config";

// Password hashing is deliberately slow, so auth tests need more than the default 5 s.
export default defineConfig({ test: { testTimeout: 30_000 } });
