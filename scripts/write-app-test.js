const fs = require('fs');
const path = require('path');
const filePath = path.resolve(__dirname, '../ui/src/App.test.jsx');
const content = `import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, it, vi } from 'vitest';
import App from './App';

const alertStatus = {
  apiReachable: true,
  mode: 'manual',
  paused: false,
  dryRun: false,
  alerts: {
    items: [
      {
        id: 'alert-1',
        type: 'schema',
        message: 'Task proposal failed validation',
        detail: 'Missing required field "riskLevel"',
        severity: 'high',
        taskId: 'task-42',
        correlationId: 'corr-123',
        actions: ['approve', 'reject', 'retry', 'acknowledge', 'open_timeline']
      }
    ],
    pendingApprovals: [],
    schemaViolations: { count: 0 }
  }
};

const createFetchMock = () => {
  const handler = vi.fn(async (url, options = {}) => {
    const payload = {}
    if (url.includes('/status')) {
      payload.status = alertStatus;
      return { ok: true, json: async () => alertStatus, text: async () => JSON.stringify(alertStatus) };
    }
    if (url.includes('/timeline')) {
      return { ok: true, json: async () => ({ entries: [] }), text: async () => '{}' };
    }
    if (url.includes('/tasks/') && options?.method === 'POST') {
      return { ok: true, json: async () => ({}), text: async () => '' };
    }
    if (url.includes('/tasks') && url.endsWith('/tasks')) {
      return { ok: true, json: async () => ({ tasks: [] }), text: async () => '[]' };
    }
    if (url.includes('/projects/') && url.includes('/tasks/')) {
      return { ok: true, json: async () => ({ id: 'task-42' }), text: async () => '{}' };
    }
    return { ok: true, json: async () => ({}), text: async () => '' };
  });
  return handler;
};

describe('App shell', () => {
  beforeEach(() => {
    global.fetch = createFetchMock();
    global.WebSocket = class {
      constructor() {
        setTimeout(() => this.onopen?.(), 0);
      }
      addEventListener() {}
      close() {}
    };
  });

  it('renders alert/status surface', async () => {
    render(<App />);
    await waitFor(() => expect(global.fetch).toHaveBeenCalled());
    expect(screen.getByText(/Status surface/i)).toBeInTheDocument();
  });

  it('dispatches alert actions from the status area', async () => {
    const fetchMock = createFetchMock();
    global.fetch = fetchMock;

    render(<App />);
    const retryButton = await screen.findByRole('button', { name: /retry/i });
    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([url, options]) =>
          url.includes('/alerts/alert-1/retry') && options?.method === 'POST'
        )
      ).toBe(true);
    });
  });
});
`;
fs.writeFileSync(filePath, content + '\n', 'utf8');
