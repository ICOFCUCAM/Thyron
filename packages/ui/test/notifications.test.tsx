import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { NotificationCenter, NotificationPreferences, type Notice, type NoticeSource } from '../src/index.js';
import { axeViolations, renderIn } from './support/render.js';

const notices: Notice[] = [
  { id: 'n1', kind: 'incident.declared', severity: 'critical', subject_type: 'incident', subject_id: 'i1', params: { severity: 'SEV1' }, created_at: '2026-12-20T10:00:00Z', read_at: null },
  { id: 'n2', kind: 'authorisation.expiring', severity: 'warning', subject_type: 'legal_authorisation', subject_id: 'a1', params: { reference: 'W-1', days_remaining: 7 }, created_at: '2026-12-19T10:00:00Z', read_at: null },
  { id: 'n3', kind: 'something.new', severity: 'info', subject_type: 'other', subject_id: null, params: {}, created_at: '2026-12-18T10:00:00Z', read_at: '2026-12-18T11:00:00Z' },
];

function source(): NoticeSource & { read: string[]; all: number } {
  const s = {
    read: [] as string[], all: 0,
    list: vi.fn(async (unreadOnly: boolean) => notices.filter((n) => !unreadOnly || !n.read_at)),
    summary: vi.fn(async () => ({ unread: 2, unread_critical: 1 })),
    markRead: vi.fn(async (id: string) => { s.read.push(id); }),
    markAllRead: vi.fn(async () => { s.all++; }),
  };
  return s;
}

describe('the notification centre (M18)', () => {
  it('shows the unread count, lists notices in the session language and follows a link, marking it read', async () => {
    const src = source();
    const go = vi.fn();
    renderIn('en', <NotificationCenter source={src} hrefFor={(n) => (n.subject_type === 'incident' ? `/incidents/${n.subject_id}` : null)} onNavigate={go} />);
    const trigger = await screen.findByRole('button', { name: 'Notifications, 2 unread' });
    expect(screen.getByText('1 critical notification unread')).toBeTruthy();
    await userEvent.click(trigger);
    expect(await screen.findByText('A severe incident was declared')).toBeTruthy();
    expect(screen.getByText('W-1 · 7 days left')).toBeTruthy();
    expect(screen.getByText('Notice')).toBeTruthy(); // an unknown kind
    expect(await axeViolations()).toEqual([]);
    await userEvent.click(screen.getByRole('link', { name: 'A severe incident was declared' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('/incidents/i1'));
    expect(src.read).toEqual(['n1']);
  });

  it('marks all read and filters to unread', async () => {
    const src = source();
    renderIn('fr', <NotificationCenter source={src} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Notifications, 2 non lues' }));
    await screen.findByText('Un incident grave a été déclaré');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Non lues seulement' }));
    await waitFor(() => expect(src.list).toHaveBeenLastCalledWith(true, expect.anything()));
    await userEvent.click(screen.getByRole('button', { name: 'Tout marquer comme lu' }));
    await waitFor(() => expect(src.all).toBe(1));
  });

  it('is accessible right to left', async () => {
    renderIn('ar', <NotificationCenter source={source()} />);
    await userEvent.click(await screen.findByRole('button', { name: /الإشعارات/ }));
    await screen.findByText('أُعلن عن حادث خطير');
    expect(await axeViolations()).toEqual([]);
  });
});

describe('notification choices', () => {
  it('a mandatory kind stays on in the application; e-mail can be chosen where configured', async () => {
    const save = vi.fn(async () => undefined);
    renderIn('en', <NotificationPreferences load={async () => [
      { kind: 'incident.declared', severity: 'critical', mandatory: true, in_app: true, email: true },
      { kind: 'review.requested', severity: 'info', mandatory: false, in_app: true, email: false },
    ]} save={save} />);
    const mandatory = await screen.findByRole('checkbox', { name: 'A severe incident was declared: in the application' });
    expect((mandatory as HTMLInputElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Content is waiting for your review: by e-mail' }));
    expect(save).toHaveBeenCalledWith('review.requested', { in_app: true, email: true });
    expect(await axeViolations()).toEqual([]);
  });

  it('without e-mail delivery the e-mail choices are off and say why', async () => {
    renderIn('en', <NotificationPreferences emailAvailable={false} load={async () => [{ kind: 'review.requested', severity: 'info', mandatory: false, in_app: true, email: false }]} save={async () => undefined} />);
    expect(await screen.findByText(/sends no e-mail/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Content is waiting for your review: by e-mail' }) as HTMLInputElement).disabled).toBe(true);
  });
});
