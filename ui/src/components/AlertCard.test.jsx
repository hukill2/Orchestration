import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, vi } from 'vitest';
import AlertCard from './AlertCard';
const alertSample = {
  id: 'alert-1',
  type: 'risk',
  message: 'Schema violation detected',
  detail: 'Task failed validation',
  severity: 'high',
  taskId: 'task-123',
  correlationId: 'corr-abc',
  actions: ['approve', 'reject', 'retry', 'acknowledge', 'open_timeline']
};
describe('AlertCard', () => {
  it('renders alert details and actions', () => {
    render(<AlertCard alert={alertSample} onAction={vi.fn()} />);
    expect(screen.getByText(/Schema violation detected/i)).toBeInTheDocument();
    expect(screen.getByText(/Task failed validation/i)).toBeInTheDocument();
    alertSample.actions.forEach((action) => {
      expect(screen.getByRole('button', { name: action.replace('_', ' ') })).toBeInTheDocument();
    });
  });
  it('calls action handler correctly', () => {
    const handler = vi.fn();
    render(<AlertCard alert={alertSample} onAction={handler} />);
    const retryBtn = screen.getByRole('button', { name: 'retry' });
    fireEvent.click(retryBtn);
    expect(handler).toHaveBeenCalledWith(alertSample, 'retry');
  });
  it('hides buttons for absent actions', () => {
    const limited = { ...alertSample, actions: ['acknowledge'] };
    render(<AlertCard alert={limited} onAction={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'retry' })).toBeNull();
  });
});
