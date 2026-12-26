/** Serialize checkout mutations until the refreshed quote has been loaded. */
export function createCheckoutUpdateLock() {
  let held = false;
  return {
    tryAcquire() {
      if (held) {
        return false;
      }
      held = true;
      return true;
    },
    release() {
      held = false;
    },
  };
}
