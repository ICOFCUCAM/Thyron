import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import {
  AppShell, Badge, Breadcrumbs, Button, Card, Checkbox, ConfirmAction, DateField, Dialog, EmptyState, ErrorBoundary, Form, Link, RadioGroup, Select,
  Skeleton, Spinner, StatusTag, Switch, Table, Tabs, TextArea, TextField,
} from '../src/index.js';
import { renderIn } from './support/render.js';

const CSS = ['components.css', 'shell.css'].map((f) => readFileSync(join(__dirname, '..', 'src', 'components', f), 'utf8')).join('\n');
const noop = () => undefined;

// Each component, with the class its layout hangs on.
const CASES: [string, ReactElement, string][] = [
  ['AppShell', <AppShell navigation={[{ href: '/', label: 'x', current: true }]} actions={<span />}><p /></AppShell>, 'thy-shell'],
  ['Button', <Button>x</Button>, 'thy-button'],
  ['Link', <Link href="/">x</Link>, 'thy-link'],
  ['TextField', <TextField label="x" hint="h" error="e" />, 'thy-field'],
  ['TextArea', <TextArea label="x" maxLength={10} showCount />, 'thy-textarea'],
  ['Select', <Select label="x" options={[{ value: 'a', label: 'a' }]} />, 'thy-select'],
  ['Checkbox', <Checkbox label="x" />, 'thy-check__row'],
  ['RadioGroup', <RadioGroup label="x" value={null} onChange={noop} options={[{ value: 'a', label: 'a' }]} inline />, 'thy-radio-group'],
  ['Switch', <Switch label="x" checked onChange={noop} />, 'thy-switch__control'],
  ['DateField', <DateField label="x" value="2027-01-02" onChange={noop} />, 'thy-date__parts'],
  ['Form', <Form onSubmit={noop} errors={{ summary: [{ fieldId: 'a', message: 'm' }], general: null, fieldError: () => undefined }}><span /></Form>, 'thy-error-summary'],
  ['Table', <Table caption="c" rows={[{ id: '1' }]} rowKey={(r) => r.id} columns={[{ key: 'id', header: 'h', align: 'end' }]} pagination={{ hasNext: true, hasPrevious: true, onNext: noop, onPrevious: noop }} />, 'thy-table'],
  ['EmptyState', <EmptyState title="x" />, 'thy-empty'],
  ['Badge', <Badge>x</Badge>, 'thy-badge'],
  ['StatusTag', <StatusTag status="published" />, 'thy-badge--success'],
  ['Dialog', <Dialog open onClose={noop} title="x" footer={<span />} />, 'thy-dialog'],
  ['Tabs', <Tabs label="x" tabs={[{ id: 'a', label: 'a', content: 'a' }]} />, 'thy-tabs__list'],
  ['Breadcrumbs', <Breadcrumbs items={[{ label: 'a', href: '/' }, { label: 'b' }]} />, 'thy-breadcrumbs__list'],
  ['Card', <Card title="x" actions={<span />}>y</Card>, 'thy-card'],
  ['Spinner', <Spinner />, 'thy-spinner'],
  ['Skeleton', <Skeleton lines={2} />, 'thy-skeleton'],
  ['ErrorBoundary', <ErrorBoundary><span /></ErrorBoundary>, ''],
  ['ConfirmAction', <ConfirmAction triggerLabel="x" title="t" confirmLabel="c" onConfirm={async () => undefined} />, 'thy-button'],
];

describe('every component works right to left', () => {
  for (const [name, ui, cls] of CASES) {
    it(name, () => {
      const { container } = renderIn('ar', ui);
      expect(document.documentElement.dir).toBe('rtl');
      expect(container.querySelector('[dir="rtl"]')).not.toBeNull();
      // No inline style at all (the CSP allows none), so layout comes only from the logical style sheet.
      expect(document.body.querySelectorAll('[style]').length).toBe(0);
      // No component pins a direction of its own except on purely numeric inputs and codes.
      for (const el of document.body.querySelectorAll('[dir="ltr"]')) expect(el.matches('input[inputmode="numeric"], code, .thy-wordmark')).toBe(true);
      if (cls) {
        expect(document.body.querySelector(`.${cls}`), cls).not.toBeNull();
        expect(CSS).toMatch(new RegExp(`\\.${cls}[\\s,{.:]`));
      }
    });
  }

  it('arrows that point along the reading direction are marked to mirror', () => {
    renderIn('ar', <><Breadcrumbs items={[{ label: 'a', href: '/' }, { label: 'b' }]} />
      <Table caption="c" rows={[]} rowKey={() => ''} columns={[]} pagination={{ hasNext: true, hasPrevious: true, onNext: noop, onPrevious: noop }} /></>);
    expect(document.querySelectorAll('.thy-icon--directional').length).toBe(3);
    expect(CSS).toMatch(/\[dir="rtl"\] \.thy-icon--directional[^{]*\{[^}]*scaleX\(-1\)/);
  });

  it('tabs: in Arabic the left arrow moves to the next tab', async () => {
    renderIn('ar', <Tabs label="x" tabs={[{ id: 'a', label: 'أ', content: '1' }, { id: 'b', label: 'ب', content: '2' }]} />);
    screen.getByRole('tab', { name: 'أ' }).focus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(screen.getByRole('tab', { name: 'ب' }).getAttribute('aria-selected')).toBe('true');
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'أ' }).getAttribute('aria-selected')).toBe('true');
  });
});
