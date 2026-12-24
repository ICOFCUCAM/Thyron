// Every component of @thyron/ui on one page, for review in the gallery and
// for the accessibility tests. The figures and the example environments are
// sample data, not defaults.
import { ApiError } from '@thyron/web-core';
import { ArrowRight, Bell, Search } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  AppShell, Badge, Breadcrumbs, Button, Card, Checkbox, ConfirmAction, DateField, Dialog, EmptyState, ErrorBoundary, Form, Icon, Link, LogoLockup, LogoMark,
  LogoWordmark, MODULE_ICONS, ModuleIcon, RadioGroup, Select, Skeleton, Spinner, StatusTag, Switch, Table, Tabs, TextArea, TextField, useFormErrors, useI18n,
  useToast, type Column, type ModuleKey, type SortState,
} from '../src/index.js';

const SAMPLE_INSTANT = '2027-03-01T08:30:00Z';
const SAMPLE_NOW = '2027-03-01T11:30:00Z';
const SAMPLE_STATUSES = ['draft', 'in_review', 'approved', 'published', 'withdrawn', 'queued', 'failed', 'pending_approval', 'token_expiring'];

interface Job { id: string; titleKey: string; status: string; at: string; costMinor: number }
const JOBS: Job[] = [
  { id: 'j1', titleKey: 'gallery.table.row1', status: 'published', at: '2027-03-01T08:30:00Z', costMinor: 0 },
  { id: 'j2', titleKey: 'gallery.table.row2', status: 'queued', at: '2027-03-02T15:00:00Z', costMinor: 1250000 },
  { id: 'j3', titleKey: 'gallery.table.row3', status: 'failed', at: '2027-03-03T06:45:00Z', costMinor: 98000 },
];

function Broken(): never {
  throw new ApiError({ code: 'request.conflict', status: 409, title: 'Conflict', requestId: 'req-3f9c2a' });
}

export function Showcase({ currency, toolbar }: { currency: string; toolbar?: ReactNode }) {
  const { t, fmt } = useI18n();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [channel, setChannel] = useState('');
  const [disclosed, setDisclosed] = useState(true);
  const [priority, setPriority] = useState<string | null>('normal');
  const [notify, setNotify] = useState(false);
  const [date, setDate] = useState('2027-03-01');
  const [submitted, setSubmitted] = useState(false);
  const [dialog, setDialog] = useState(false);
  const [sort, setSort] = useState<SortState>({ key: 'at', direction: 'ascending' });
  const [page, setPage] = useState(1);
  const [broken, setBroken] = useState(false);
  const errors = useFormErrors(
    submitted && !title ? new ApiError({ code: 'request.invalid', status: 400, title: 'Invalid', requestId: 'req-1', fieldErrors: [{ field: '/title', message: t('gallery.field.titleError') }] }) : null,
    { title: 'gallery-title', body: 'gallery-body' },
  );
  const rows = [...JOBS].sort((a, b) => (sort.direction === 'ascending' ? 1 : -1) * a.at.localeCompare(b.at));
  const jobColumns: Column<Job>[] = [
    { key: 'title', header: t('gallery.table.title'), rowHeader: true, cell: (r) => t(r.titleKey) },
    { key: 'status', header: t('gallery.table.status'), cell: (r) => <StatusTag status={r.status} /> },
    { key: 'at', header: t('gallery.table.scheduled'), sortable: true, cell: (r) => fmt.dateTime(r.at) },
    { key: 'cost', header: t('gallery.table.cost'), align: 'end', cell: (r) => fmt.moneyMinor(r.costMinor, currency) },
  ];

  return (
    <AppShell
      navigation={[
        { href: '#content', label: t('gallery.nav.content'), current: true },
        { href: '#calendar', label: t('gallery.nav.calendar') },
        { href: '#analytics', label: t('gallery.nav.analytics') },
      ]}
      actions={toolbar}
    >
      <Breadcrumbs items={[{ label: t('gallery.crumbs.home'), href: '#' }, { label: t('gallery.crumbs.content'), href: '#content' }, { label: t('gallery.crumbs.item') }]} />
      <h1>{t('gallery.title')}</h1>
      <p><Badge tone="info">{t('gallery.identity')}</Badge></p>

      <div className="gallery-grid">
        <Card title={t('gallery.section.brand')}>
          <div className="gallery-logos">
            <div className="gallery-logo-panel gallery-logo-panel--auto"><LogoLockup height={40} /><LogoMark height={40} /><LogoWordmark height={22} /></div>
            <div className="gallery-logo-panel gallery-logo-panel--light"><LogoLockup variant="on-light" height={40} /></div>
            <div className="gallery-logo-panel gallery-logo-panel--dark"><LogoLockup variant="on-dark" height={40} /></div>
          </div>
          <h3 className="gallery-subtitle">{t('gallery.brand.modules')}</h3>
          <ul className="gallery-modules">
            {(Object.keys(MODULE_ICONS) as ModuleKey[]).map((m) => (
              <li key={m}><ModuleIcon module={m} size={24} /><span>{t(`gallery.module.${m}`)}</span></li>
            ))}
          </ul>
          <div className="gallery-row">
            <Button variant="primary">{t('gallery.button.submit')} <Icon icon={ArrowRight} size={18} directional /></Button>
            <Button><Icon icon={Search} size={18} /> {t('gallery.brand.search')}</Button>
            <Button variant="ghost"><Icon icon={Bell} size={18} label={t('gallery.brand.notifications')} /></Button>
          </div>
          <h3 className="gallery-subtitle">{t('gallery.brand.chart')}</h3>
          <ol className="gallery-swatches">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => <li key={n} className={`gallery-swatch gallery-swatch--${n}`}><span className="thy-num" dir="ltr">{`--thy-chart-${n}`}</span></li>)}
          </ol>
          <h3 className="gallery-subtitle">{t('gallery.brand.type')}</h3>
          <p className="gallery-type gallery-type--display">{t('gallery.brand.typeSample')}</p>
          <p className="gallery-type">{t('gallery.brand.typeBody')}</p>
          <p className="gallery-type thy-num"><code>{'sha256:3f9c2a 0123456789'}</code> · <span className="thy-kpi">{fmt.number(1234567.891)}</span></p>
        </Card>

        <Card title={t('gallery.section.buttons')}>
          <div className="gallery-row">
            <Button variant="primary">{t('gallery.button.submit')}</Button>
            <Button>{t('gallery.button.save')}</Button>
            <Button variant="danger">{t('gallery.button.withdraw')}</Button>
            <Button variant="ghost">{t('gallery.button.more')}</Button>
            <Button variant="primary" loading>{t('gallery.button.submit')}</Button>
          </div>
          <div className="gallery-row">
            <Link href="#policy">{t('gallery.link.policy')}</Link>
            <Link href="https://example.org/" external>{t('gallery.link.policy')}</Link>
          </div>
        </Card>

        <Card title={t('gallery.section.fields')}>
          <Form onSubmit={() => setSubmitted(true)} errors={errors}>
            <TextField id="gallery-title" label={t('gallery.field.title')} hint={t('gallery.field.titleHint')} required value={title} onChange={(e) => setTitle(e.target.value)} error={errors.fieldError('title')} />
            <TextArea id="gallery-body" label={t('gallery.field.body')} value={body} onChange={(e) => setBody(e.target.value)} maxLength={500} showCount />
            <Select label={t('gallery.field.channel')} placeholder={t('gallery.field.channelChoose')} value={channel} onChange={(e) => setChannel(e.target.value)}
              options={[{ value: 'web', label: t('gallery.field.channel.web') }, { value: 'social', label: t('gallery.field.channel.social') }]} />
            <Checkbox label={t('gallery.field.disclosure')} checked={disclosed} onChange={(e) => setDisclosed(e.target.checked)} />
            <RadioGroup label={t('gallery.field.priority')} value={priority} onChange={setPriority} inline
              options={[{ value: 'normal', label: t('gallery.field.priority.normal') }, { value: 'urgent', label: t('gallery.field.priority.urgent') }]} />
            <Switch label={t('gallery.field.notify')} checked={notify} onChange={setNotify} />
            <DateField label={t('gallery.field.date')} value={date} onChange={setDate} />
            <div className="gallery-row">
              <Button type="submit" variant="primary">{t('gallery.button.submit')}</Button>
            </div>
          </Form>
        </Card>

        <Card title={t('gallery.section.table')}>
          <Table
            caption={t('gallery.table.caption')}
            rowKey={(r) => r.id}
            rows={rows}
            sort={sort}
            onSortChange={setSort}
            columns={jobColumns}
            pagination={{ hasPrevious: page > 1, hasNext: page < 3, onNext: () => setPage(page + 1), onPrevious: () => setPage(page - 1), page }}
          />
          {/* Mobile access: the same table as cards when it is narrower than 36rem (narrow the window to see it). */}
          <Table reflow="cards" caption={t('gallery.table.cardsCaption')} rowKey={(r) => r.id} rows={rows} sort={sort} onSortChange={setSort} columns={jobColumns} />
          <EmptyState headingLevel={3} title={t('gallery.empty.title')} description={t('gallery.empty.description')} action={<Button variant="primary">{t('gallery.empty.action')}</Button>} />
        </Card>

        <Card title={t('gallery.section.status')}>
          <div className="gallery-row">{SAMPLE_STATUSES.map((s) => <StatusTag key={s} status={s} />)}</div>
        </Card>

        <Card title={t('gallery.section.feedback')}>
          <div className="gallery-row">
            <Button onClick={() => toast.show({ message: t('gallery.toast.saved'), tone: 'success' })}>{t('gallery.toast.show')}</Button>
            <Button onClick={() => setDialog(true)}>{t('gallery.dialog.open')}</Button>
            <ConfirmAction tone="danger" triggerLabel={t('gallery.confirm.trigger')} title={t('gallery.confirm.title')} description={t('gallery.confirm.description')}
              confirmLabel={t('gallery.confirm.confirm')} onConfirm={async () => { toast.show({ message: t('gallery.toast.saved') }); }} />
            <Button variant="ghost" onClick={() => setBroken(true)}>{t('gallery.error.trigger')}</Button>
            <Spinner label={t('gallery.spinner')} />
          </div>
          <Skeleton shape="heading" />
          <Skeleton lines={2} />
          <Skeleton shape="card" />
          <Dialog open={dialog} onClose={() => setDialog(false)} title={t('gallery.dialog.title')} description={t('gallery.dialog.body')}
            footer={<><Button onClick={() => setDialog(false)}>{t('ui.common.cancel')}</Button><Button variant="primary" onClick={() => setDialog(false)}>{t('gallery.button.submit')}</Button></>} />
          <Tabs label={t('gallery.tabs.label')} tabs={[
            { id: 'drafts', label: t('gallery.tabs.drafts'), content: <p>{t('gallery.tabs.draftsBody')}</p> },
            { id: 'review', label: t('gallery.tabs.review'), content: <p>{t('gallery.tabs.reviewBody')}</p> },
            { id: 'published', label: t('gallery.tabs.published'), content: <p>{t('gallery.tabs.publishedBody')}</p> },
          ]} />
          <ErrorBoundary key={String(broken)}>{broken ? <Broken /> : null}</ErrorBoundary>
        </Card>

        <Card title={t('gallery.section.formats')}>
          <dl className="gallery-formats">
            <dt>{t('gallery.formats.date')}</dt><dd>{fmt.date(SAMPLE_INSTANT, 'long')}</dd>
            <dt>{t('gallery.formats.dateTime')}</dt><dd>{fmt.dateTime(SAMPLE_INSTANT)}</dd>
            <dt>{t('gallery.formats.number')}</dt><dd>{fmt.number(1234567.891)}</dd>
            <dt>{t('gallery.formats.money')}</dt><dd>{fmt.moneyMinor(1250000, currency)}</dd>
            <dt>{t('gallery.formats.relative')}</dt><dd>{fmt.relativeTime(SAMPLE_INSTANT, SAMPLE_NOW)}</dd>
            <dt>{t('gallery.formats.list')}</dt><dd>{fmt.list([t('gallery.nav.content'), t('gallery.nav.calendar'), t('gallery.nav.analytics')])}</dd>
            <dt>{t('gallery.section.status')}</dt><dd>{t('gallery.formats.items', { count: 0 })} · {t('gallery.formats.items', { count: 2 })} · {t('gallery.formats.items', { count: 11 })}</dd>
          </dl>
        </Card>
      </div>
    </AppShell>
  );
}
