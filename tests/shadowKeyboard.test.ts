import { describe, expect, it, vi } from 'vitest';
import { attachShadowKeyboardIsolation } from '../src/content/keyboardIsolation';

describe('attachShadowKeyboardIsolation', () => {
  it('blocks keydown/keypress/keyup from reaching GitHub document hotkey listeners', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const mount = document.createElement('div');
    const input = document.createElement('input');
    mount.appendChild(input);
    shadow.appendChild(mount);

    // Simulates GitHub's @github/hotkey document listener calling preventDefault on 'a'
    const githubHotkeyListener = vi.fn((e: KeyboardEvent) => {
      if (e.key === 'a' && (e.target as HTMLElement)?.tagName !== 'INPUT') {
        e.preventDefault();
      }
    });
    document.addEventListener('keydown', githubHotkeyListener);

    const onEscape = vi.fn();
    const detach = attachShadowKeyboardIsolation(shadow, onEscape);

    const mountListener = vi.fn();
    mount.addEventListener('keydown', mountListener);

    const keyEvent = new KeyboardEvent('keydown', {
      key: 'a',
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    input.dispatchEvent(keyEvent);

    // React's mount element still sees the event, but GitHub's document listener never does
    expect(mountListener).toHaveBeenCalledTimes(1);
    expect(githubHotkeyListener).not.toHaveBeenCalled();
    expect(keyEvent.defaultPrevented).toBe(false);

    // Cleanup
    detach();
    document.removeEventListener('keydown', githubHotkeyListener);
    host.remove();
  });

  it('invokes onEscapeOutsideInput only when Escape is pressed outside an input', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const input = document.createElement('input');
    const panel = document.createElement('div');
    shadow.append(input, panel);

    const onEscape = vi.fn();
    const detach = attachShadowKeyboardIsolation(shadow, onEscape);

    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    expect(onEscape).not.toHaveBeenCalled();

    input.blur();
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    expect(onEscape).toHaveBeenCalledTimes(1);

    detach();
    host.remove();
  });
});
