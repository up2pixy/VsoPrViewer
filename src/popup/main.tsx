import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { normalizeOriginPattern } from '../adapter/url';

const CUSTOM_HOSTS_KEY = 'customGheHosts';

const Popup: React.FC = () => {
  const [hosts, setHosts] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadHosts = async () => {
    const data = await chrome.storage.sync.get(CUSTOM_HOSTS_KEY);
    setHosts(Array.isArray(data[CUSTOM_HOSTS_KEY]) ? data[CUSTOM_HOSTS_KEY] : []);
  };

  useEffect(() => {
    void loadHosts();
  }, []);

  const syncHosts = async (nextHosts: string[]) => {
    await chrome.storage.sync.set({ [CUSTOM_HOSTS_KEY]: nextHosts });
    await chrome.runtime.sendMessage({ type: 'SYNC_CUSTOM_HOSTS' });
    setHosts(nextHosts);
  };

  const handleAddHost = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus(null);
    setError(null);

    const pattern = normalizeOriginPattern(input);
    if (!pattern) {
      setError('Enter a valid HTTPS host, e.g. github.mycompany.com');
      return;
    }

    if (
      pattern === 'https://github.com/*' ||
      /^https:\/\/[^/]+\.ghe\.com\/\*$/i.test(pattern) ||
      pattern === 'https://ghe.com/*'
    ) {
      setStatus('github.com and *.ghe.com are already enabled by default.');
      return;
    }

    if (hosts.includes(pattern)) {
      setStatus('Host is already configured.');
      return;
    }

    const granted = await chrome.permissions.request({ origins: [pattern] });
    if (!granted) {
      setError('Permission denied by user.');
      return;
    }

    await syncHosts([...hosts, pattern]);
    setInput('');
    setStatus(`Enabled ${pattern}. Refresh any open PR tabs on this host.`);
  };

  const handleRemoveHost = async (pattern: string) => {
    setStatus(null);
    setError(null);
    const next = hosts.filter((h) => h !== pattern);
    await syncHosts(next);
    await chrome.permissions.remove({ origins: [pattern] });
    setStatus(`Removed ${pattern}.`);
  };

  return (
    <div>
      <h2>DevOps PR Viewer for GitHub</h2>
      <p>
        Uses your active browser session (no PAT needed). Enabled by default on{' '}
        <code>https://github.com/*</code> and <code>https://*.ghe.com/*</code>.
      </p>

      <form className="row" onSubmit={(e) => void handleAddHost(e)}>
        <input
          type="text"
          placeholder="github.mycompany.com"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button type="submit">Add Host</button>
      </form>

      {hosts.length > 0 && (
        <ul>
          {hosts.map((host) => (
            <li key={host}>
              <span>{host}</span>
              <button
                type="button"
                className="secondary"
                onClick={() => void handleRemoveHost(host)}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      {status && <div className="status">{status}</div>}
      {error && <div className="error">{error}</div>}
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Popup />
  </React.StrictMode>
);
