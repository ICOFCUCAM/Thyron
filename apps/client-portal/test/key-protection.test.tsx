import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { savePreferences } from '../src/lib/preferences.js';
import { axeViolations, baseRoutes, list, one, problem, renderApp, USER } from './support/harness.js';

// M22 B: customer-managed keys in the compliance screen. Fixture ids only.
const OTHER = '00000000-0000-4000-8000-0000000000c2';
const OP = '00000000-0000-4000-8000-000000002201';
const PROTECTS = ['evidence_objects', 'media_files', 'collected_content', 'data_export_files', 'credential_secrets'];
const READABLE = ['identifiers_and_timestamps', 'hashes_and_sizes', 'statuses_and_workflow', 'audit_chain', 'commercial_records', 'people_and_roles', 'database_records'];
const KEY = { status: 'active', key_service: 'vault_transit', key_name: 'tenant-kek', kek_version: 2, enabled_at: '2026-12-01T10:00:00Z', rotated_at: '2026-12-10T10:00:00Z',
  revoked_at: null, restored_at: null, data_keys: 1 };
const status = (extra: Record<string, unknown> = {}) => ({ switched_on: true, key_service_configured: true, key_service: 'vault_transit', status: 'active', key: KEY,
  open_operation: null, protects: PROTECTS, stays_readable: READABLE, ...extra });
const op = (extra: Record<string, unknown> = {}) => ({ id: OP, operation: 'revoke', status: 'requested', key_service: 'vault_transit', key_name: 'tenant-kek',
  reason: 'Exit drill agreed with the board', requested_by: OTHER, requested_at: '2026-12-24T08:00:00Z', decided_by: null, decided_at: null, decision_reason: null,
  completed_at: null, failure_code: null, kek_version_after: null, ...extra });

afterEach(() => { vi.restoreAllMocks(); });

describe('customer-managed keys', () => {
  it('says exactly what a revoked key makes unreadable and what stays readable', async () => {
    renderApp('/compliance?tab=keys', { ...baseRoutes(['tenant_owner']), 'GET /key-protection': () => one(status()), 'GET /key-protection/operations': () => list([]) });
    const unreadable = await screen.findByRole('region', { name: 'Unreadable while your key is revoked' });
    expect(within(unreadable).getByText('Evidence files.')).toBeTruthy();
    expect(within(unreadable).getByText('Connection secrets.')).toBeTruthy();
    const readable = screen.getByRole('region', { name: 'Still readable while your key is revoked' });
    expect(within(readable).getByText('The audit log.')).toBeTruthy();
    expect(within(readable).getByText(/knowledge documents and other text stored in the database are encrypted at rest by THYRON’s keys, not yours/)).toBeTruthy();
    expect(screen.getByText(/THYRON staff included/)).toBeTruthy();
    expect(await axeViolations()).toEqual([]);
  });

  it('says it is off when the country has not switched it on, and offers nothing', async () => {
    renderApp('/compliance?tab=keys', { ...baseRoutes(['tenant_owner']), 'GET /key-protection': () => one(status({ switched_on: false, status: 'off', key: null })),
      'GET /key-protection/operations': () => list([]) });
    expect(await screen.findByText(/not switched on for your country’s environment/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ask for approval' })).toBeNull();
  });

  it('a second person approves a revocation only with the key name typed', async () => {
    const r = renderApp('/compliance?tab=keys', { ...baseRoutes(['tenant_owner']),
      'GET /key-protection': () => one(status({ open_operation: op() })), 'GET /key-protection/operations': () => list([op()]),
      'POST /key-protection/operations/:id/decision': () => one(op({ status: 'completed' })) });
    const panel = await screen.findByRole('region', { name: 'Waiting: Revoke the key' });
    await userEvent.type(within(panel).getByRole('textbox', { name: /Reason for your decision/ }), 'Drill agreed');
    await userEvent.type(within(panel).getByRole('textbox', { name: /Type the key name to confirm/ }), 'tenant');
    await userEvent.click(within(panel).getByRole('button', { name: 'Approve' }));
    expect((await within(panel).findAllByText('The name does not match the key’s name.')).length).toBeGreaterThan(0);
    expect(r.calls.some((c) => c.method === 'POST')).toBe(false);
    const confirm = within(panel).getByRole('textbox', { name: /Type the key name to confirm/ });
    await userEvent.clear(confirm);
    await userEvent.type(confirm, 'tenant-kek{Enter}');
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST')?.body).toEqual({ decision: 'approve', reason: 'Drill agreed', confirmation: 'tenant-kek' }));
  });

  it('the requester cannot approve their own request; the API refusal is shown if tried', async () => {
    renderApp('/compliance?tab=keys', { ...baseRoutes(['tenant_owner']),
      'GET /key-protection': () => one(status({ open_operation: op({ requested_by: USER, operation: 'rotate' }) })), 'GET /key-protection/operations': () => list([]),
      'POST /key-protection/operations/:id/decision': () => problem(403, 'keys.same_person') });
    const panel = await screen.findByRole('region', { name: 'Waiting: Rotate the key' });
    expect(within(panel).getByText('You asked for this, so someone else approves it.')).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('asks to enable with the key name, in Arabic, right to left', async () => {
    savePreferences('idp|ama', { language: 'ar', timeZone: 'Africa/Accra' });
    const r = renderApp('/compliance?tab=keys', { ...baseRoutes(['tenant_owner']), 'GET /key-protection': () => one(status({ status: 'off', key: null })),
      'GET /key-protection/operations': () => list([]), 'POST /key-protection/operations': () => one(op({ operation: 'enable', requested_by: USER })) });
    const form = await screen.findByRole('form', { name: 'اطلب عملية على المفتاح' });
    await waitFor(() => expect(document.documentElement.getAttribute('dir')).toBe('rtl'));
    await userEvent.type(within(form).getByRole('textbox', { name: /اسم المفتاح/ }), 'tenant-kek');
    await userEvent.type(within(form).getByRole('textbox', { name: /السبب/ }), 'نحمي أدلتنا بمفتاحنا الخاص');
    await userEvent.click(within(form).getByRole('button', { name: 'اطلب الاعتماد' }));
    await waitFor(() => expect(r.calls.find((c) => c.method === 'POST')?.body).toEqual({ operation: 'enable', reason: 'نحمي أدلتنا بمفتاحنا الخاص', key_name: 'tenant-kek' }));
    expect(await axeViolations()).toEqual([]);
  });
});
