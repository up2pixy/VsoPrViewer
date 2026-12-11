import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parsePrUrl } from '../adapter/url';
import type { PrContext } from '../types/pr';
import { App } from './App';
import { attachShadowKeyboardIsolation } from './keyboardIsolation';
import stylesText from './styles.css?inline';

const LAUNCH_BUTTON_ID = 'vso-pr-viewer-launch-btn';
const SHADOW_HOST_ID = 'vso-pr-viewer-shadow-host';

let currentContext: PrContext | null = null;
let overlayOpen = false;
let shadowRootMount: Root | null = null;
let detachKeyboardIsolation: (() => void) | null = null;

function removeLaunchButton(): void {
  document.getElementById(LAUNCH_BUTTON_ID)?.remove();
}

function closeOverlay(): void {
  overlayOpen = false;
  if (detachKeyboardIsolation) {
    detachKeyboardIsolation();
    detachKeyboardIsolation = null;
  }
  if (shadowRootMount) {
    shadowRootMount.unmount();
    shadowRootMount = null;
  }
  document.getElementById(SHADOW_HOST_ID)?.remove();
  document.documentElement.style.overflow = '';
}

function openOverlay(context: PrContext): void {
  closeOverlay();
  overlayOpen = true;

  const host = document.createElement('div');
  host.id = SHADOW_HOST_ID;
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = stylesText;
  shadow.appendChild(styleEl);

  const mountEl = document.createElement('div');
  shadow.appendChild(mountEl);

  detachKeyboardIsolation = attachShadowKeyboardIsolation(shadow, closeOverlay);

  document.documentElement.style.overflow = 'hidden';

  shadowRootMount = createRoot(mountEl);
  shadowRootMount.render(
    <React.StrictMode>
      <App context={context} onClose={closeOverlay} />
    </React.StrictMode>
  );
}

function injectLaunchButton(context: PrContext): void {
  const existing = document.getElementById(LAUNCH_BUTTON_ID);
  if (existing) return;

  const button = document.createElement('button');
  button.id = LAUNCH_BUTTON_ID;
  button.type = 'button';
  button.textContent = 'ADO PR View';
  button.title = 'Review this Pull Request in an Azure DevOps styled PR UX (uses current browser session)';

  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (overlayOpen) {
      closeOverlay();
    } else {
      openOverlay(context);
    }
  });

  // Prefer GitHub's PR header action bar; fall back to a clean floating button
  const headerActions =
    document.querySelector('.gh-header-actions') ??
    document.querySelector('[data-testid="pr-header-actions"]');

  if (headerActions) {
    button.className = 'btn btn-sm';
    button.style.backgroundColor = '#0078d4';
    button.style.color = '#ffffff';
    button.style.borderColor = '#0078d4';
    button.style.fontWeight = '600';
    headerActions.prepend(button);
  } else {
    button.style.position = 'fixed';
    button.style.bottom = '20px';
    button.style.right = '20px';
    button.style.zIndex = '2147483630';
    button.style.padding = '8px 14px';
    button.style.borderRadius = '4px';
    button.style.border = '1px solid #005a9e';
    button.style.backgroundColor = '#0078d4';
    button.style.color = '#ffffff';
    button.style.fontWeight = '600';
    button.style.fontSize = '13px';
    button.style.cursor = 'pointer';
    button.style.boxShadow = '0 2px 8px rgba(0, 0, 0, 0.25)';
    document.body.appendChild(button);
  }
}

function syncWithCurrentUrl(): void {
  const parsed = parsePrUrl(window.location.href);
  const changed = parsed?.url !== currentContext?.url;

  if (!parsed) {
    if (overlayOpen) closeOverlay();
    removeLaunchButton();
    currentContext = null;
    return;
  }

  if (changed) {
    if (overlayOpen) closeOverlay();
    removeLaunchButton();
    currentContext = parsed;
  }

  injectLaunchButton(parsed);
}

function init(): void {
  syncWithCurrentUrl();

  // GitHub uses Turbo for client-side navigation
  document.addEventListener('turbo:load', syncWithCurrentUrl);
  document.addEventListener('turbo:render', syncWithCurrentUrl);
  window.addEventListener('popstate', syncWithCurrentUrl);

  // Close overlay on Escape
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlayOpen) {
      closeOverlay();
    }
  });

  // Fallback observer in case GitHub replaces the PR header DOM dynamically
  let lastUrl = window.location.href;
  const observer = new MutationObserver(() => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      syncWithCurrentUrl();
    } else if (currentContext && !document.getElementById(LAUNCH_BUTTON_ID)) {
      injectLaunchButton(currentContext);
    }
  });

  observer.observe(document.body, { childList: true, subtree: true });
}

init();
