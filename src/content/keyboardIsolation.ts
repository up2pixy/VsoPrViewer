/**
 * Prevents keyboard events originating inside our Shadow DOM from bubbling out to GitHub's
 * document/window hotkey listeners (which see retargeted `event.target === shadowHost <div>`
 * and call `preventDefault()` on shortcuts like 'a', 'l', 's', '/', etc.).
 *
 * Attached on the ShadowRoot (parent of React's mount element) in the bubble phase so
 * React event delegation and native input editing run normally before propagation stops.
 */
export function attachShadowKeyboardIsolation(
  shadow: ShadowRoot,
  onEscapeOutsideInput: () => void
): () => void {
  const onKeyDown = (event: Event) => {
    event.stopPropagation();

    if (event instanceof KeyboardEvent && event.key === 'Escape') {
      const active = shadow.activeElement;
      const isEditable =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable);

      if (!isEditable) {
        onEscapeOutsideInput();
      }
    }
  };

  const stopBubble = (event: Event) => {
    event.stopPropagation();
  };

  shadow.addEventListener('keydown', onKeyDown);
  shadow.addEventListener('keypress', stopBubble);
  shadow.addEventListener('keyup', stopBubble);

  return () => {
    shadow.removeEventListener('keydown', onKeyDown);
    shadow.removeEventListener('keypress', stopBubble);
    shadow.removeEventListener('keyup', stopBubble);
  };
}
