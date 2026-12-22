import { ApiError, createAuth } from '@thyron/web-core';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  AppShell, AuthProvider, Breadcrumbs, Button, Checkbox, ConfirmAction, DateField, Dialog, EmptyState, ErrorBoundary, Form, Link, RadioGroup, Select,
  SignInButton, Spinner, StatusTag, Switch, Table, Tabs, TextArea, TextField, ThyronProvider, useCursorPagination, useFormErrors, useToast,
} from '../src/index.js';
import { localeFor, renderIn } from './support/render.js';

describe('ThyronProvider', () => {
  it('sets lang and dir on the document from the locale', () => {
    render(<ThyronProvider locale={localeFor('ar')}><p>x</p></ThyronProvider>);
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');
  });

  it('components outside a provider say so', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Button>x</Button>)).toThrow(/ThyronProvider/);
    vi.mocked(console.error).mockRestore();
  });

  it('application catalogues are merged over the design system', () => {
    const locale = localeFor('fr');
    render(<ThyronProvider locale={locale} catalogues={{ en: { 'app.hello': 'Hello' }, fr: { 'app.hello': 'Bonjour', 'ui.dialog.close': 'Fermer la fenêtre' } }}>
      <Dialog open onClose={() => undefined} title="T" />
    </ThyronProvider>);
    expect(screen.getByRole('button', { name: 'Fermer la fenêtre' })).toBeTruthy();
  });
});

describe('AppShell', () => {
  it('has a skip link to the main landmark, a banner and a labelled navigation with the current page', async () => {
    renderIn('en', <AppShell navigation={[{ href: '/a', label: 'Content', current: true }, { href: '/b', label: 'Calendar' }]}><p>Body</p></AppShell>);
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    expect(screen.getByRole('banner')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Content' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'THYRON' })).toBeTruthy();
    await userEvent.tab();
    expect(document.activeElement).toBe(skip);
    await userEvent.click(skip);
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });
});

describe('Button and Link', () => {
  it('a loading button is busy, announces it and ignores clicks', async () => {
    const onClick = vi.fn();
    renderIn('en', <Button loading onClick={onClick}>Save</Button>);
    const b = screen.getByRole('button', { name: /Save/ });
    expect(b.getAttribute('aria-busy')).toBe('true');
    expect(b.textContent).toContain('Working, please wait');
    await userEvent.click(b);
    expect(onClick).not.toHaveBeenCalled();
    expect(b.getAttribute('type')).toBe('button');
  });

  it('an external link opens safely and says it opens a new tab', () => {
    renderIn('fr', <Link href="https://example.org" external>Politique</Link>);
    const a = screen.getByRole('link', { name: /Politique.*nouvel onglet/ });
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.getAttribute('target')).toBe('_blank');
  });

  it('SignInButton is named "Sign in" and starts the sign-in', async () => {
    const auth = createAuth({ issuer: 'https://id.example.test', clientId: 'c', apiBaseUrl: 'https://api.example.test/api/v1' }, { origin: 'https://app.example.test' });
    const signIn = vi.spyOn(auth, 'signIn').mockResolvedValue();
    renderIn('en', <AuthProvider auth={auth}><SignInButton /></AuthProvider>);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signIn).toHaveBeenCalledWith(expect.objectContaining({ stepUp: false, uiLocales: ['en'] }));
  });
});

describe('fields', () => {
  it('a text field is labelled, describes its hint and error, and is marked invalid', () => {
    renderIn('en', <TextField label="Title" hint="Shown publicly" error="Enter a title" required />);
    const input = screen.getByRole('textbox', { name: /Title/ });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(input.hasAttribute('required')).toBe(true);
    const described = input.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent);
    expect(described).toEqual(['Shown publicly', 'Error: Enter a title']);
  });

  it('a text area counts characters in the locale', async () => {
    function C() { const [v, setV] = useState(''); return <TextArea label="Reason" maxLength={500} showCount value={v} onChange={(e) => setV(e.target.value)} />; }
    renderIn('ar', <C />);
    await userEvent.type(screen.getByRole('textbox'), 'abc');
    expect(screen.getByText(/3 من 500/)).toBeTruthy();
  });

  it('select, checkbox, radio group and switch work by keyboard', async () => {
    const onSwitch = vi.fn();
    function C() {
      const [r, setR] = useState<string | null>('a');
      return (
        <>
          <Select label="Channel" options={[{ value: 'w', label: 'Web' }, { value: 's', label: 'Social' }]} placeholder="Choose" defaultValue="" />
          <Checkbox label="Disclosed" />
          <RadioGroup label="Priority" value={r} onChange={setR} options={[{ value: 'a', label: 'Normal' }, { value: 'b', label: 'Urgent' }]} />
          <Switch label="Notify" checked={false} onChange={onSwitch} />
        </>
      );
    }
    renderIn('en', <C />);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Channel' }), 's');
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('s');
    const box = screen.getByRole('checkbox', { name: 'Disclosed' });
    box.focus();
    await userEvent.keyboard(' ');
    expect((box as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('group', { name: 'Priority' })).toBeTruthy();
    await userEvent.click(screen.getByRole('radio', { name: 'Urgent' }));
    expect((screen.getByRole('radio', { name: 'Urgent' }) as HTMLInputElement).checked).toBe(true);
    const sw = screen.getByRole('switch', { name: 'Notify' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    sw.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
    expect(onSwitch).toHaveBeenCalledTimes(2);
    expect(onSwitch).toHaveBeenCalledWith(true);
  });
});

describe('DateField', () => {
  function C({ onChange }: { onChange: (v: string) => void }) {
    const [v, setV] = useState('');
    return <DateField label="Publication date" value={v} onChange={(x) => { setV(x); onChange(x); }} />;
  }

  it('orders the parts by locale and emits an ISO date only when real', async () => {
    const onChange = vi.fn();
    renderIn('fr', <C onChange={onChange} />);
    const parts = screen.getAllByRole('textbox').map((i) => i.id.split('-').pop());
    expect(parts).toEqual(['day', 'month', 'year']);
    await userEvent.type(screen.getByRole('textbox', { name: 'Jour' }), '31');
    await userEvent.type(screen.getByRole('textbox', { name: 'Mois' }), '2');
    await userEvent.type(screen.getByRole('textbox', { name: 'Année' }), '2027');
    expect(onChange).toHaveBeenLastCalledWith(''); // 31 February does not exist
    await userEvent.clear(screen.getByRole('textbox', { name: 'Jour' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Jour' }), '28');
    expect(onChange).toHaveBeenLastCalledWith('2027-02-28');
    expect(screen.getByRole('group', { name: 'Publication date' })).toBeTruthy();
  });

  it('accepts Arabic-Indic digits', async () => {
    const onChange = vi.fn();
    renderIn('ar', <C onChange={onChange} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'اليوم' }), { target: { value: '٠١' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'الشهر' }), { target: { value: '٠٣' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'السنة' }), { target: { value: '٢٠٢٧' } });
    expect(onChange).toHaveBeenLastCalledWith('2027-03-01');
  });
});

describe('Form and error summary', () => {
  function C({ error }: { error: unknown }) {
    const errors = useFormErrors(error, { title: 'f-title', reason: 'f-reason' });
    return (
      <Form onSubmit={() => undefined} errors={errors}>
        <TextField id="f-title" label="Title" error={errors.fieldError('title')} />
        <TextArea id="f-reason" label="Reason" error={errors.fieldError('/reason')} />
      </Form>
    );
  }

  it('binds problem-detail field errors to fields, summarises them, focuses the summary and links to the field', async () => {
    const error = new ApiError({
      code: 'request.invalid', status: 400, title: 'Invalid', requestId: 'r1',
      fieldErrors: [{ field: '/reason', message: 'String must contain at least 5 character(s)', code: 'too_small' }, { field: '/title', message: 'Required' }, { field: '/other', message: 'Unknown field' }],
    });
    renderIn('fr', <C error={error} />);
    const summary = screen.getByRole('alert');
    expect(document.activeElement).toBe(summary);
    expect(within(summary).getByRole('heading').textContent).toBe('Un problème est survenu');
    const links = within(summary).getAllByRole('link');
    // Field order, the coded message translated, the uncoded one as the server sent it.
    expect(links.map((l) => l.textContent)).toEqual(['Required', 'Cette valeur est trop courte ou trop petite.']);
    expect(summary.textContent).toContain('Unknown field');
    expect(screen.getByRole('textbox', { name: 'Reason' }).getAttribute('aria-invalid')).toBe('true');
    await userEvent.click(links[1]!);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Reason' }));
  });

  it('a problem without field errors shows a localised message with its code and request id', () => {
    renderIn('en', <C error={new ApiError({ code: 'request.conflict', status: 409, title: 'Conflict', requestId: 'req-77' })} />);
    const summary = screen.getByRole('alert');
    expect(summary.textContent).toContain('Someone changed this in the meantime');
    expect(summary.textContent).toContain('request.conflict');
    expect(summary.textContent).toContain('req-77');
  });

  it('no errors, no summary', () => {
    renderIn('en', <C error={null} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Table', () => {
  const rows = [{ id: '1', name: 'Alpha', amount: 3 }, { id: '2', name: 'Beta', amount: 10 }];

  it('has a caption, sorts by its sortable columns with aria-sort, and pages by cursor', async () => {
    const onSort = vi.fn();
    const onNext = vi.fn();
    renderIn('en', <Table caption="Jobs" rows={rows} rowKey={(r) => r.id} sort={{ key: 'name', direction: 'ascending' }} onSortChange={onSort}
      columns={[{ key: 'name', header: 'Name', sortable: true, rowHeader: true }, { key: 'amount', header: 'Amount', align: 'end' }]}
      pagination={{ hasNext: true, hasPrevious: false, onNext, onPrevious: () => undefined, page: 1 }} />);
    expect(screen.getByRole('table', { name: 'Jobs' })).toBeTruthy();
    const header = screen.getByRole('columnheader', { name: /Name/ });
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    expect(screen.getByRole('columnheader', { name: 'Amount' }).hasAttribute('aria-sort')).toBe(false);
    await userEvent.click(within(header).getByRole('button'));
    expect(onSort).toHaveBeenCalledWith({ key: 'name', direction: 'descending' });
    expect(screen.getByRole('rowheader', { name: 'Alpha' })).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Pages' });
    expect((within(nav).getByRole('button', { name: /Previous/ }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(within(nav).getByRole('button', { name: /Next/ }));
    expect(onNext).toHaveBeenCalled();
  });

  it('shows the empty state when there are no rows', () => {
    renderIn('en', <Table caption="Jobs" rows={[]} rowKey={() => 'x'} columns={[{ key: 'name', header: 'Name' }]} empty={<EmptyState title="No jobs" />} />);
    expect(screen.getByRole('heading', { name: 'No jobs' })).toBeTruthy();
  });

  it('useCursorPagination follows next_cursor forward and back', async () => {
    const fetchPage = vi.fn(async (cursor: string | null) => (cursor === null
      ? { items: ['a', 'b'], nextCursor: 'c2', hasMore: true, requestId: 'r' }
      : { items: ['c'], nextCursor: null, hasMore: false, requestId: 'r' }));
    function C() {
      const p = useCursorPagination(fetchPage);
      return <Table caption="Letters" rows={p.items.map((x) => ({ x }))} rowKey={(r) => r.x} columns={[{ key: 'x', header: 'Letter' }]} pagination={p.pagination} loading={p.loading} />;
    }
    renderIn('en', <C />);
    await screen.findByText('b');
    await userEvent.click(screen.getByRole('button', { name: /Next/ }));
    await screen.findByText('c');
    expect(fetchPage).toHaveBeenLastCalledWith('c2');
    await userEvent.click(screen.getByRole('button', { name: /Previous/ }));
    await screen.findByText('a');
    expect(fetchPage).toHaveBeenLastCalledWith(null);
  });
});

describe('StatusTag', () => {
  it('labels API statuses in the language, with a tone class; unknown values show as they are', () => {
    renderIn('fr', <><StatusTag status="in_review" /><StatusTag status="failed" /><StatusTag status="brand_new_status" /></>);
    expect(screen.getByText('En relecture').closest('.thy-badge')!.className).toContain('thy-badge--warning');
    expect(screen.getByText('Échec').closest('.thy-badge')!.className).toContain('thy-badge--danger');
    expect(screen.getByText('brand_new_status').closest('.thy-badge')!.className).toContain('thy-badge--neutral');
  });
});

describe('Dialog', () => {
  function C() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        <Dialog open={open} onClose={() => setOpen(false)} title="Schedule" description="Choose a time" footer={<><button>One</button><button>Two</button></>} />
      </>
    );
  }

  it('moves focus in, traps Tab, closes on Escape and returns focus', async () => {
    renderIn('en', <C />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await userEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Schedule' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Close' }));
    await userEvent.tab();
    await userEvent.tab();
    expect(document.activeElement!.textContent).toBe('Two');
    await userEvent.tab();
    expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: 'Close' }));
    await userEvent.tab({ shift: true });
    expect(document.activeElement!.textContent).toBe('Two');
    expect(opener.closest('[inert]')).not.toBeNull();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(opener.closest('[inert]')).toBeNull();
  });
});

describe('ConfirmAction', () => {
  it('requires a reason of at least five characters, then runs the change with it', async () => {
    const onConfirm = vi.fn(async () => undefined);
    renderIn('en', <ConfirmAction triggerLabel="Withdraw" title="Withdraw this?" confirmLabel="Withdraw now" tone="danger" onConfirm={onConfirm} />);
    await userEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Withdraw this?' });
    const reason = within(dialog).getByRole('textbox', { name: /Reason/ });
    expect(document.activeElement).toBe(reason);
    await userEvent.type(reason, 'abc');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Withdraw now' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('alert').textContent).toContain('at least 5 characters');
    await userEvent.type(reason, 'de f');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Withdraw now' }));
    expect(onConfirm).toHaveBeenCalledWith('abcde f');
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('shows the API problem in the dialog and keeps it open', async () => {
    const onConfirm = vi.fn(async () => { throw new ApiError({ code: 'auth.role_required', status: 403, title: 'No', requestId: 'req-9' }); });
    renderIn('en', <ConfirmAction triggerLabel="Suspend" title="Suspend?" confirmLabel="Suspend now" onConfirm={onConfirm} />);
    await userEvent.click(screen.getByRole('button', { name: 'Suspend' }));
    await userEvent.type(screen.getByRole('textbox', { name: /Reason/ }), 'Contract ended');
    await userEvent.click(screen.getByRole('button', { name: 'Suspend now' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Your role does not allow this.');
    expect(alert.textContent).toContain('req-9');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});

describe('Toast', () => {
  it('announces in a polite region, errors in an assertive one, and errors do not time out', async () => {
    vi.useFakeTimers();
    let api: ReturnType<typeof useToast> | null = null;
    function C() { api = useToast(); return null; }
    renderIn('en', <C />, { toasts: true });
    const polite = screen.getByRole('status');
    const assertive = screen.getAllByRole('alert').find((el) => el.classList.contains('thy-toast-region'))!;
    act(() => { api!.show({ message: 'Saved', tone: 'success', timeoutMs: 1000 }); api!.show({ message: 'Publishing failed', tone: 'danger' }); });
    expect(polite.textContent).toContain('Saved');
    expect(assertive.textContent).toContain('Publishing failed');
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(polite.textContent).not.toContain('Saved');
    expect(assertive.textContent).toContain('Publishing failed');
    vi.useRealTimers();
    await userEvent.click(within(assertive).getByRole('button', { name: 'Dismiss message' }));
    expect(assertive.textContent).not.toContain('Publishing failed');
  });
});

describe('Tabs', () => {
  it('arrow keys, Home and End move and select; panels are labelled', async () => {
    renderIn('en', <Tabs label="Views" tabs={[{ id: 'a', label: 'Drafts', content: 'D' }, { id: 'b', label: 'Review', content: 'R' }, { id: 'c', label: 'Published', content: 'P' }]} />);
    expect(screen.getByRole('tablist', { name: 'Views' })).toBeTruthy();
    const first = screen.getByRole('tab', { name: 'Drafts' });
    first.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Review' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel', { name: 'Review' }).textContent).toBe('R');
    await userEvent.keyboard('{End}');
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Published' }));
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(first);
    await userEvent.keyboard('{Home}{ArrowLeft}');
    expect(document.activeElement!.textContent).toBe('Published');
    expect(first.getAttribute('tabindex')).toBe('-1');
  });
});

describe('Breadcrumbs, Spinner, EmptyState', () => {
  it('breadcrumbs mark the current page', () => {
    renderIn('en', <Breadcrumbs items={[{ label: 'Home', href: '/' }, { label: 'Item' }]} />);
    expect(screen.getByRole('navigation', { name: 'You are here' })).toBeTruthy();
    expect(screen.getByText('Item').getAttribute('aria-current')).toBe('page');
  });

  it('a spinner is a status with a label', () => {
    renderIn('ar', <Spinner />);
    expect(screen.getByRole('status').textContent).toBe('جارٍ التحميل');
  });
});

describe('ErrorBoundary', () => {
  it('shows the localised message with the problem code and request id, and can try again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let fail = true;
    function Boom() {
      if (fail) throw new ApiError({ code: 'request.not_found', status: 404, title: 'Not found', requestId: 'req-404' });
      return <p>Recovered</p>;
    }
    const onError = vi.fn();
    renderIn('fr', <ErrorBoundary onError={onError}><Boom /></ErrorBoundary>);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Cet élément n’existe pas');
    expect(alert.textContent).toContain('request.not_found');
    expect(alert.textContent).toContain('req-404');
    expect(onError).toHaveBeenCalled();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Réessayer' }));
    expect(screen.getByText('Recovered')).toBeTruthy();
    vi.mocked(console.error).mockRestore();
  });
});
