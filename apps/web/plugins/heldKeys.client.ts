import { createHeldKeys } from '~/lib/focus';

export default defineNuxtPlugin(() => {
  const heldKeys = createHeldKeys();
  window.addEventListener('keydown', heldKeys.keyDown, { capture: true });
  window.addEventListener('keyup', heldKeys.keyUp, { capture: true });
  window.addEventListener('blur', heldKeys.letGo);
  return { provide: { heldKeys } };
});
