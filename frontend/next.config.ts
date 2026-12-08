import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const require = createRequire(import.meta.url);
const tailwindLoader = require.resolve("@tailwindcss/turbopack");
const frontendDir = path.dirname(fileURLToPath(import.meta.url));

function matchesPlainCss(test: unknown): boolean {
  if (test instanceof RegExp) {
    return test.test("globals.css") && !test.test("globals.module.css");
  }
  if (Array.isArray(test)) {
    return test.some(matchesPlainCss);
  }
  return false;
}

function attachTailwindWebpackLoader(rules: unknown[]) {
  for (const rule of rules) {
    if (!rule || typeof rule !== "object") continue;
    const candidate = rule as {
      oneOf?: unknown[];
      test?: unknown;
      use?: unknown[];
    };
    if (Array.isArray(candidate.oneOf)) {
      attachTailwindWebpackLoader(candidate.oneOf);
    }
    if (matchesPlainCss(candidate.test) && Array.isArray(candidate.use)) {
      const hasPostcss = candidate.use.some(
        (entry) =>
          typeof entry === "object" &&
          entry !== null &&
          typeof (entry as { loader?: string }).loader === "string" &&
          (entry as { loader: string }).loader.includes("postcss-loader"),
      );
      const alreadyAttached = candidate.use.some(
        (entry) =>
          entry === tailwindLoader ||
          (typeof entry === "object" && entry !== null && (entry as { loader?: string }).loader === tailwindLoader),
      );
      if (hasPostcss && !alreadyAttached) {
        candidate.use.push({
          loader: tailwindLoader,
          options: { base: frontendDir },
        });
      }
    }
  }
}

const nextConfig: NextConfig = {
  /* config options here */
  output: "standalone",
<<<<<<< Updated upstream
=======
  serverExternalPackages: ["lightningcss", "@tailwindcss/turbopack", "@tailwindcss/node", "@tailwindcss/oxide"],
>>>>>>> Stashed changes
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  webpack: (config) => {
    if (Array.isArray(config.module?.rules)) {
      attachTailwindWebpackLoader(config.module.rules);
    }
    return config;
  },
};

export default nextConfig;
