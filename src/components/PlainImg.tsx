import type { ComponentPropsWithoutRef } from "react";

/*
 * The one place a plain <img> lives. The site is a static export, so
 * next/image has nothing to optimise, and its lint rule is switched off for
 * this file in eslint.config.mjs rather than with a comment at each use.
 * Use this instead of <img>; src/lib/noImgDisable.test.ts rejects new
 * suppressions of that rule.
 */
export default function PlainImg({
  alt,
  ...props
}: Omit<ComponentPropsWithoutRef<"img">, "alt"> & { alt: string }) {
  return <img alt={alt} {...props} />;
}
