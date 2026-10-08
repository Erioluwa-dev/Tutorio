import type { NextConfig } from "next";

const config: NextConfig = {
  // The workspace db package ships TypeScript sources.
  transpilePackages: ["@tutorio/db", "@tutorio/core", "@tutorio/ai", "@tutorio/learning"],
  // postgres.js and pglite must stay external to the server bundle.
  serverExternalPackages: ["postgres", "@electric-sql/pglite"],
};

export default config;
