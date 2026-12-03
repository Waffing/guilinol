/** Strict mobile/touch-only check (IDOK-235 / IDOK-672): excludes touchscreen laptops with a fine pointer. */
export function isStrictMobileDevice(): boolean {
  if (typeof matchMedia !== 'function') return false
  return matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches
}
