import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  turbopack: {
    // The workspace root, not this package.
    //
    // Turbopack resolves the workspace root by looking for the nearest
    // package manager lockfile, and it needs `next` itself to be inside
    // that root. In a monorepo `next` is hoisted to the repository root,
    // so the root has to be pinned there — otherwise the build fails with
    // "Could not find the Next.js package (next/package.json)".
    //
    // Pinning it also keeps Turbopack from walking up to a parent
    // directory that happens to contain its own lockfile.
    root: path.resolve(import.meta.dirname, "..", ".."),
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
