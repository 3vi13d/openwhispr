/// <reference types="vite/client" />

import "react";

declare module "react" {
  interface CSSProperties {
    WebkitAppRegion?: "drag" | "no-drag";
  }
}

declare module "*.png" {
  const src: string;
  export default src;
}

declare module "*.svg" {
  const src: string;
  export default src;
}

declare module "*.jpg" {
  const src: string;
  export default src;
}

declare module "*.gif" {
  const src: string;
  export default src;
}

// Injected by src/vite.config.mjs at build time (Ed fork build stamp).
declare global {
  const __ED_BUILD_INFO__: { sha: string; branch: string; built: string };
}

export {};
