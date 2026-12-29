/** A message of yours written a moment ago: in Playful it pops in once. Older ones never do, so opening a chat stays still. */
export const isFresh = (sentAt: number, now: number = Date.now()): boolean => now - sentAt < 1500;
