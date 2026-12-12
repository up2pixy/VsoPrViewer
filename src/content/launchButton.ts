import type { PrContext } from '../types/pr';

export const LAUNCH_BUTTON_ID = 'vso-pr-viewer-launch-btn';

const HEADER_ACTION_SELECTORS = [
  '.gh-header-show .gh-header-actions',
  '.gh-header-actions',
  '[data-testid="pr-header-actions"]',
  '[data-component="PH_Actions"]',
  '[class*="PageHeader-Actions"]',
];

function isVisible(element: HTMLElement): boolean {
  for (let ancestor: HTMLElement | null = element; ancestor; ancestor = ancestor.parentElement) {
    const style = window.getComputedStyle(ancestor);
    if (ancestor.hidden || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
  }
  const rect = element.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findVisibleHeaderActions(): HTMLElement | null {
  for (const selector of HEADER_ACTION_SELECTORS) {
    for (const candidate of document.querySelectorAll<HTMLElement>(selector)) {
      if (isVisible(candidate)) return candidate;
    }
  }
  return null;
}

export function removeLaunchButton(): void {
  document.getElementById(LAUNCH_BUTTON_ID)?.remove();
}

export function ensureLaunchButton(context: PrContext, onClick: () => void): void {
  const header = findVisibleHeaderActions();
  const target = header ?? document.body;
  const existing = document.getElementById(LAUNCH_BUTTON_ID);
  if (existing?.parentElement === target && existing.dataset.prUrl === context.url) return;
  existing?.remove();

  const button = document.createElement('button');
  button.id = LAUNCH_BUTTON_ID;
  button.type = 'button';
  button.textContent = 'ADO PR View';
  button.title = 'Review this Pull Request in an Azure DevOps styled PR UX (uses current browser session)';
  button.dataset.prUrl = context.url;
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClick();
  });

  button.style.backgroundColor = '#0078d4';
  button.style.color = '#ffffff';
  button.style.fontWeight = '600';
  button.style.cursor = 'pointer';
  if (header) {
    button.className = 'btn btn-sm';
    button.style.borderColor = '#0078d4';
    header.prepend(button);
  } else {
    button.style.position = 'fixed';
    button.style.bottom = '20px';
    button.style.right = '20px';
    button.style.zIndex = '2147483630';
    button.style.padding = '8px 14px';
    button.style.borderRadius = '4px';
    button.style.border = '1px solid #005a9e';
    button.style.fontSize = '13px';
    button.style.boxShadow = '0 2px 8px rgba(0, 0, 0, 0.25)';
    document.body.appendChild(button);
  }
}
