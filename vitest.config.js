import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { readSuite } from "./test/suite.ts";

// Only Node.js can read the files of the suite, so they are passed to the tests.
const provide = { suite: readSuite() };

export default defineConfig({
    test: {
        projects: [
            {
                test: {
                    name: "node",
                    provide,
                    // Vite turns every export into a getter, which roughly doubles parse times in
                    // benchmarks. Nothing here needs its transforms, so use Node's own loader.
                    experimental: { viteModuleRunner: false },
                    include: ["src/**/*.test.ts", "bench/**/*.test.js"],
                    exclude: ["src/**/*.browser.test.ts"],
                },
            },
            {
                test: {
                    name: "browser",
                    provide,
                    include: ["src/**/*.test.ts", "bench/**/*.test.js"],
                    exclude: ["src/**/*.node.test.ts"],
                    browser: {
                        enabled: true,
                        headless: true,
                        provider: playwright(),
                        instances: [{ browser: "chromium" }],
                    },
                },
            },
        ],
    },
});
