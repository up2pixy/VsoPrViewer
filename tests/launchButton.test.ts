import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ensureLaunchButton,
  LAUNCH_BUTTON_ID,
  removeLaunchButton,
} from '../src/content/launchButton';
import type { PrContext } from '../src/types/pr';

const context: PrContext = {
  origin: 'https://github.com', owner: 'up2pixy', repo: 'VsoPrViewer', prNumber: 2,
  url: 'https://github.com/up2pixy/VsoPrViewer/pull/2',
};

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, top: 0, left: 0, bottom: 30, right: 100,
    width: 100, height: 30, toJSON: () => ({}),
  });
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('ensureLaunchButton', () => {
  it.each([
    'hidden',
    'style="display: none"',
    'style="visibility: hidden"',
    'style="opacity: 0"',
  ])('ignores a header inside a hidden ancestor (%s)', (attribute) => {
    document.body.innerHTML = `<div ${attribute}><div class="gh-header-actions"></div></div>`;
    ensureLaunchButton(context, vi.fn());
    const button = document.getElementById(LAUNCH_BUTTON_ID);
    expect(button?.parentElement).toBe(document.body);
    expect(button?.style.position).toBe('fixed');
  });

  it('skips hidden classic headers in favor of visible Primer actions', () => {
    document.body.innerHTML = `
      <div hidden><div class="gh-header-actions"></div></div>
      <div data-component="PH_Actions"></div>
    `;
    ensureLaunchButton(context, vi.fn());
    expect(document.getElementById(LAUNCH_BUTTON_ID)?.parentElement)
      .toBe(document.querySelector('[data-component="PH_Actions"]'));
  });

  it('falls back when a header has no rendered size', () => {
    document.body.innerHTML = '<div class="gh-header-actions"></div>';
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockReturnValue(new DOMRect());
    ensureLaunchButton(context, vi.fn());
    expect(document.getElementById(LAUNCH_BUTTON_ID)?.parentElement).toBe(document.body);
  });

  it('moves the button as the header hydrates, becomes hidden, or is replaced', () => {
    const onClick = vi.fn();
    ensureLaunchButton(context, onClick);
    const header = document.createElement('div');
    header.className = 'gh-header-actions';
    document.body.appendChild(header);
    ensureLaunchButton(context, onClick);
    expect(document.getElementById(LAUNCH_BUTTON_ID)?.parentElement).toBe(header);
    header.hidden = true;
    ensureLaunchButton(context, onClick);
    expect(document.getElementById(LAUNCH_BUTTON_ID)?.parentElement).toBe(document.body);
    header.outerHTML = '<div data-testid="pr-header-actions"></div>';
    ensureLaunchButton(context, onClick);
    expect(document.getElementById(LAUNCH_BUTTON_ID)?.parentElement)
      .toBe(document.querySelector('[data-testid="pr-header-actions"]'));
    expect(document.querySelectorAll(`#${LAUNCH_BUTTON_ID}`)).toHaveLength(1);
    document.getElementById(LAUNCH_BUTTON_ID)?.click();
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('does not mutate stable placement and replaces stale PR callbacks', () => {
    const oldClick = vi.fn();
    ensureLaunchButton(context, oldClick);
    const original = document.getElementById(LAUNCH_BUTTON_ID);
    ensureLaunchButton(context, oldClick);
    expect(document.getElementById(LAUNCH_BUTTON_ID)).toBe(original);
    const nextClick = vi.fn();
    ensureLaunchButton({ ...context, prNumber: 3, url: context.url.replace('/2', '/3') }, nextClick);
    document.getElementById(LAUNCH_BUTTON_ID)?.click();
    expect(nextClick).toHaveBeenCalledTimes(1);
    expect(oldClick).not.toHaveBeenCalled();
    removeLaunchButton();
    expect(document.getElementById(LAUNCH_BUTTON_ID)).toBeNull();
  });
});
