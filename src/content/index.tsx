import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { parsePrUrl } from '../adapter/url';
import type { PrContext } from '../types/pr';
import { App } from './App';
import { attachShadowKeyboardIsolation } from './keyboardIsolation';
import { ensureLaunchButton, removeLaunchButton } from './launchButton';
import stylesText from './styles.css?inline';

const SHADOW_HOST_ID = 'vso-pr-viewer-shadow-host';

let currentContext: PrContext | null = null;
let overlayOpen = false;
let shadowRootMount: Root | null = null;
let detachKeyboardIsolation: (() => void) | null = null;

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
  ensureLaunchButton(context, () => {
    if (overlayOpen) {
      closeOverlay();
    } else {
      openOverlay(context);
    }
  });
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
  window.addEventListener('resize', syncWithCurrentUrl);

  // Close overlay on Escape
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlayOpen) {
      closeOverlay();
    }
  });

  // Recheck placement after React hydration or responsive header visibility changes.
  let scheduled = false;
  const observer = new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      syncWithCurrentUrl();
    });
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style', 'hidden'],
  });
}

init();
