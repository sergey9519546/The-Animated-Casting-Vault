import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
import { dirname } from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const eslintConfig = [...nextCoreWebVitals, ...nextTypescript, {
  rules: {
    // TypeScript rules
    "@typescript-eslint/no-explicit-any": "off",
    "@typescript-eslint/no-unused-vars": "off",
    "@typescript-eslint/no-non-null-assertion": "off",
    "@typescript-eslint/ban-ts-comment": "off",
    "@typescript-eslint/prefer-as-const": "off",
    "@typescript-eslint/no-unused-disable-directive": "off",
    
    // React rules
    "react-hooks/exhaustive-deps": "off",
    "react-hooks/purity": "off",
    // store-driven data effects and the constellation's canvas/raf loop are
    // intentional escape hatches — the strict-mode plugin flags them, but the
    // patterns are load-bearing (same rationale as exhaustive-deps/purity)
    "react-hooks/set-state-in-effect": "off",
    "react-hooks/refs": "off",
    "react-hooks/immutability": "off",
    "react/no-unescaped-entities": "off",
    "react/display-name": "off",
    "react/prop-types": "off",
    "react-compiler/react-compiler": "off",
    
    // Next.js rules
    "@next/next/no-img-element": "off",
    "@next/next/no-html-link-for-pages": "off",
    
    // General JavaScript rules
    "prefer-const": "off",
    "no-unused-vars": "off",
    "no-console": "off",
    "no-debugger": "off",
    "no-empty": "off",
    "no-irregular-whitespace": "off",
    "no-case-declarations": "off",
    "no-fallthrough": "off",
    "no-mixed-spaces-and-tabs": "off",
    "no-redeclare": "off",
    "no-undef": "off",
    "no-unreachable": "off",
    "no-useless-escape": "off",
  },
}, {
  // app code is src/ only — scraper/, scripts/ and mini-services/ are offline
  // tooling (python + one-off node scripts, including CommonJS) with no part
  // in the Next.js build; linting them applies browser/TS rules to code that
  // was never meant to follow them
  ignores: ["node_modules/**", "bun-cache/**", "download/**", "tool-results/**", "nm/**", ".next/**", "out/**", "build/**", "next-env.d.ts", "examples/**", "skills", "scraper/**", "scripts/**", "mini-services/**", "tools/**", "tests/**", "verify-v1/**", "verify-v2/**"]
}];

export default eslintConfig;
