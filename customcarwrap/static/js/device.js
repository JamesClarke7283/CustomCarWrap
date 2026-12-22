// What kind of device this is, for the few things CSS can't decide.

/** A finger is the main pointer. */
export const touch = matchMedia('(pointer: coarse)').matches;

/** A phone: browsers there close pages that use a lot of graphics memory, so textures are smaller. */
export const phone = touch && Math.min(screen.width, screen.height) < 600;
