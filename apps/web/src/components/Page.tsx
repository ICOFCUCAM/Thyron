import { Fragment, type ReactNode } from 'react';
import { format, formatDate, type CapabilityRef, type Card, type Dynamic, type Link, type Section, type Status, type Table } from '../i18n';
import { DRAFT_DATES, DRAFT_PAGES, LEGAL_DRAFT_DATE, RELATED, STATUS_LINE_PAGES, pageHref, trail, type PageId } from '../site';
import { HomeVisual } from './HomeVisual';
import { DecisionFlow, PlatformDiagram } from './Diagrams';
import { CAPABILITY_ICON, CARD_ICONS, Icon, PAGE_ICON, SECTION_ICON, type IconName } from './icons';
import { SiteFooter, SiteHeader, StatusLine, taglineLang, type PageContext } from './Layout';

/** Fills {name} placeholders with nodes (a link, for example). */
function rich(text: string, vars: Record<string, ReactNode>): ReactNode {
  const parts = text.split(/(\{\w+\})/g);
  return parts.map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part);
    return m && m[1]! in vars ? <Fragment key={i}>{vars[m[1]!]}</Fragment> : part;
  });
}

function linkHref(ctx: PageContext, l: Pick<Link, 'page' | 'hash'>): string {
  return `${pageHref(ctx.locale.code, l.page)}${l.hash ? `#${l.hash}` : ''}`;
}

function Badge({ ctx, status }: { ctx: PageContext; status?: Status }) {
  if (!status) return null;
  return <span className={`badge badge-${status}`}>{ctx.messages.common.status[status]}</span>;
}

function IconTile({ name, size = 'm' }: { name: IconName; size?: 's' | 'm' | 'l' }) {
  return <span className={`icon-tile icon-tile-${size}`}><Icon name={name} size={size === 'l' ? 26 : size === 's' ? 18 : 22} /></span>;
}

function Links({ ctx, links, primary }: { ctx: PageContext; links: Link[]; primary?: boolean }) {
  return (
    <p className="actions">
      {links.map((l, i) => (
        <a key={`${l.page}#${l.hash ?? ''}`} className={primary && i === 0 ? 'button button-primary' : 'button button-secondary'} href={linkHref(ctx, l)}>
          {l.label}
          {(!primary || i > 0) && <span className="button-arrow" aria-hidden="true" />}
        </a>
      ))}
    </p>
  );
}

function DynamicText({ ctx, dynamic }: { ctx: PageContext; dynamic: Dynamic }) {
  const value = ctx.settings[dynamic.setting];
  if (!value) return <>{dynamic.unset.map((p, i) => <p key={i}>{p}</p>)}</>;
  const href = dynamic.setting === 'enquiryEmail' ? `mailto:${value}` : value;
  const label = value.replace(/^mailto:/, '');
  const link = <a href={href} dir="ltr">{label}</a>;
  return <>{dynamic.set.map((p, i) => <p key={i}>{rich(p, { value: link })}</p>)}</>;
}

function gridClass(n: number) {
  return `cards cards-${n === 4 || n === 8 ? 4 : n === 2 ? 2 : 3}`;
}

function Cards({ ctx, cards, icons }: { ctx: PageContext; cards: Card[]; icons?: readonly IconName[] }) {
  return (
    <ul className={gridClass(cards.length)}>
      {cards.map((card, i) => (
        <li key={card.title} className="card">
          {icons?.[i] && <IconTile name={icons[i]!} />}
          <h3 className="card-title">{card.title} <Badge ctx={ctx} status={card.status} /></h3>
          <p>{card.body}</p>
          {card.items && (
            <ul className="ticks">
              {card.items.map((it) => <li key={it}>{it}</li>)}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A capability's name and status, from the capabilities page (one place for both). */
function capability(ctx: PageContext, id: string): { heading: string; status?: Status } {
  const s = ctx.messages.pages.capabilities.sections.find((x) => x.id === id);
  if (!s) throw new Error(`no capability ${id} on the capabilities page`);
  return { heading: s.heading, status: s.status };
}

function CapabilityCards({ ctx, refs }: { ctx: PageContext; refs: CapabilityRef[] }) {
  return (
    <ul className={`${gridClass(refs.length)} cards-capabilities`}>
      {refs.map((r) => {
        const cap = capability(ctx, r.id);
        return (
          <li key={r.id} className="card card-link">
            <IconTile name={CAPABILITY_ICON[r.id] ?? 'Boxes'} />
            <h3 className="card-title">
              <a href={`${pageHref(ctx.locale.code, 'capabilities')}#${r.id}`}>{cap.heading}</a> <Badge ctx={ctx} status={cap.status} />
            </h3>
            <p>{r.body}</p>
          </li>
        );
      })}
    </ul>
  );
}

/** Links shown as cards: each target page with its icon and its own description. */
function HubCards({ ctx, links }: { ctx: PageContext; links: Link[] }) {
  return (
    <ul className={`${gridClass(links.length)} cards-hub`}>
      {links.map((l) => (
        <li key={l.page} className="card card-link">
          <IconTile name={PAGE_ICON[l.page]} />
          <h3 className="card-title"><a href={linkHref(ctx, l)}>{l.label}</a></h3>
          <p>{ctx.messages.pages[l.page].meta.description}</p>
        </li>
      ))}
    </ul>
  );
}

function TableView({ ctx, id, table, capabilities }: { ctx: PageContext; id: string; table: Table; capabilities?: CapabilityRef[] }) {
  const compare = Boolean(capabilities);
  return (
    <div className={`table-wrap${compare ? ' table-compare' : ''}`} role="region" aria-labelledby={`${id}-caption`} tabIndex={0}>
      <table>
        <caption id={`${id}-caption`}>{table.caption}</caption>
        <thead>
          <tr>{table.head.map((h) => <th key={h} scope="col">{h}</th>)}</tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (c === 0 ? <th key={c} scope="row">{cell}</th> : <td key={c}>{cell}</td>))}
            </tr>
          ))}
        </tbody>
        {capabilities && (
          <tbody>
            {table.moduleHeading && (
              <tr className="table-group"><th scope="colgroup" colSpan={table.head.length}>{table.moduleHeading}</th></tr>
            )}
            {capabilities.map((r) => {
              const cap = capability(ctx, r.id);
              return (
                <tr key={r.id}>
                  <th scope="row">
                    <a href={`${pageHref(ctx.locale.code, 'capabilities')}#${r.id}`}>{cap.heading}</a> <Badge ctx={ctx} status={cap.status} />
                  </th>
                  {table.head.slice(1).map((h) => <td key={h}><span className="cell-check" aria-hidden="true" />{r.body}</td>)}
                </tr>
              );
            })}
          </tbody>
        )}
      </table>
    </div>
  );
}

function Glossary({ ctx, section }: { ctx: PageContext; section: Section }) {
  const collator = new Intl.Collator(ctx.locale.intl);
  const terms = [...(section.terms ?? [])].sort((a, b) => collator.compare(a.term, b.term));
  return (
    <dl className="glossary">
      {terms.map((t) => (
        <div key={t.term} className="glossary-entry">
          <dt>{t.term}</dt>
          <dd>{t.definition}</dd>
        </div>
      ))}
    </dl>
  );
}

function SectionView({ ctx, page, section }: { ctx: PageContext; page: PageId; section: Section }) {
  const hid = `${section.id}-heading`;
  const key = `${page}/${section.id}`;
  const icon = SECTION_ICON[key];
  const wide = Boolean(section.cards || section.table || section.capabilities || section.layout);
  const tone = section.tone ? ` tone-${section.tone}` : '';
  return (
    <section id={section.id} aria-labelledby={hid} className={`section${tone}${wide ? '' : ' section-simple'}${section.layout ? ` layout-${section.layout}` : ''}`}>
      <div className="container">
        <div className="section-head">
          {section.kicker && <p className="kicker">{section.kicker}</p>}
          <h2 id={hid}>
            {icon && <IconTile name={icon} size="s" />}
            <span className="section-title">{section.heading}</span> <Badge ctx={ctx} status={section.status} />
          </h2>
        </div>
        <div className="section-body">
          <div className="prose">
            {section.paragraphs?.map((p, i) => <p key={i}>{p}</p>)}
            {section.dynamic && <DynamicText ctx={ctx} dynamic={section.dynamic} />}
          </div>
          {section.layout === 'flow' && section.cards && <DecisionFlow steps={section.cards} icons={CARD_ICONS[key] ?? []} />}
          {section.layout === 'diagram' && section.diagram && <PlatformDiagram d={section.diagram} />}
          {section.layout === 'glossary' && <Glossary ctx={ctx} section={section} />}
          {section.lists && (
            <div className={section.lists.length > 1 ? 'lists lists-split' : 'lists'}>
              {section.lists.map((l) => (
                <div key={l.heading} className="list-block">
                  <h3>{l.heading}</h3>
                  <ul className="ticks">
                    {l.items.map((it) => <li key={it}>{it}</li>)}
                  </ul>
                </div>
              ))}
            </div>
          )}
          {section.cards && section.layout !== 'flow' && <Cards ctx={ctx} cards={section.cards} icons={CARD_ICONS[key]} />}
          {section.capabilities && !section.table && <CapabilityCards ctx={ctx} refs={section.capabilities} />}
          {section.table && <TableView ctx={ctx} id={section.id} table={section.table} capabilities={section.capabilities} />}
          {section.layout === 'hub' && section.links && <HubCards ctx={ctx} links={section.links} />}
          {section.note && <p className="note">{section.note}</p>}
          {section.links && section.layout !== 'hub' && <Links ctx={ctx} links={section.links} />}
        </div>
      </div>
    </section>
  );
}

/**
 * Independent security engagements (M22): only the summaries a second super
 * administrator approved (THYRON_WEB_ASSURANCE_SUMMARIES). With none, nothing
 * is shown: no heading, no placeholder.
 */
function Engagements({ ctx }: { ctx: PageContext }) {
  const list = ctx.settings.assuranceSummaries;
  if (list.length === 0) return null;
  const e = ctx.messages.common.engagements;
  return (
    <section id="independent-assessments" aria-labelledby="independent-assessments-heading" className="section section-simple">
      <div className="container">
        <div className="section-head"><h2 id="independent-assessments-heading"><span className="section-title">{e.heading}</span></h2></div>
        <div className="section-body">
          <div className="prose"><p>{e.intro}</p></div>
          <ul className="cards cards-2">
            {list.map((x) => (
              <li key={`${x.kind}-${x.starts_on}-${x.provider_name}`} className="card">
                <h3 className="card-title">{e.kinds[x.kind]}</h3>
                <p className="note">
                  {x.ends_on
                    ? format(e.byline, { provider: x.provider_name, from: formatDate(x.starts_on, ctx.locale.intl), to: formatDate(x.ends_on, ctx.locale.intl) })
                    : format(e.bylineOngoing, { provider: x.provider_name, from: formatDate(x.starts_on, ctx.locale.intl) })}
                </p>
                <p lang={x.summary_language} dir="auto">{x.public_summary}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}

function Breadcrumbs({ ctx, page }: { ctx: PageContext; page: PageId }) {
  const c = ctx.messages.common;
  return (
    <nav className="breadcrumb" aria-label={c.breadcrumbLabel}>
      <ol>
        {trail(page).map((p) => (
          <li key={p}><a href={pageHref(ctx.locale.code, p)} aria-current={p === page ? 'page' : undefined}>{c.nav[p]}</a></li>
        ))}
      </ol>
    </nav>
  );
}

function Related({ ctx, page }: { ctx: PageContext; page: PageId }) {
  const pages = RELATED[page];
  if (pages.length === 0) return null;
  const c = ctx.messages.common;
  return (
    <section className="section related" aria-labelledby="related-heading">
      <div className="container">
        <h2 id="related-heading" className="related-heading">{c.relatedHeading}</h2>
        <ul className="cards cards-3 cards-hub">
          {pages.map((p) => (
            <li key={p} className="card card-link">
              <IconTile name={PAGE_ICON[p]} size="s" />
              <h3 className="card-title"><a href={pageHref(ctx.locale.code, p)}>{c.nav[p]}</a></h3>
              <p>{ctx.messages.pages[p].meta.description}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function HomeHero({ ctx }: { ctx: PageContext }) {
  const c = ctx.messages.common;
  const m = ctx.messages.pages.home;
  return (
    <div className="hero hero-home">
      <div className="container hero-grid">
        <div className="hero-copy">
          {m.hero.eyebrow && <p className="eyebrow">{m.hero.eyebrow}</p>}
          <h1 lang={m.hero.heading === c.tagline ? taglineLang(ctx) : undefined}>{m.hero.heading}</h1>
          <p className="lead">{m.hero.lead}</p>
          {m.hero.actions && <Links ctx={ctx} links={m.hero.actions} primary />}
          <StatusLine ctx={ctx} tone="dark" />
        </div>
        {m.visual && <div className="hero-visual"><HomeVisual v={m.visual} /></div>}
      </div>
    </div>
  );
}

function PageHero({ ctx, page }: { ctx: PageContext; page: PageId }) {
  const c = ctx.messages.common;
  const m = ctx.messages.pages[page];
  return (
    <div className="hero">
      <div className="container">
        <Breadcrumbs ctx={ctx} page={page} />
        <div className="hero-title">
          <IconTile name={PAGE_ICON[page]} size="l" />
          <div>
            {m.hero.eyebrow && <p className="eyebrow">{m.hero.eyebrow}</p>}
            <h1 lang={m.hero.heading === c.tagline ? taglineLang(ctx) : undefined}>{m.hero.heading}</h1>
          </div>
        </div>
        <p className="lead">{m.hero.lead}</p>
        {m.hero.actions && <Links ctx={ctx} links={m.hero.actions} primary />}
        {DRAFT_PAGES.has(page) && (
          <div className="draft-banner" role="note">
            <p><strong>{c.draftBanner}</strong></p>
            <p>{format(c.draftDated, { date: formatDate(DRAFT_DATES[page] ?? LEGAL_DRAFT_DATE, ctx.locale.intl) })}</p>
          </div>
        )}
        {STATUS_LINE_PAGES.has(page) && <StatusLine ctx={ctx} tone="dark" />}
      </div>
    </div>
  );
}

export function PageBody({ ctx, page }: { ctx: PageContext; page: PageId }) {
  const c = ctx.messages.common;
  const m = ctx.messages.pages[page];
  const isHome = page === 'home';
  const toc = !isHome && m.sections.length >= 4;
  return (
    <>
      <a className="skip-link" href="#main">{c.skipToContent}</a>
      <SiteHeader ctx={ctx} current={page} />
      <main id="main" tabIndex={-1}>
        {isHome ? <HomeHero ctx={ctx} /> : <PageHero ctx={ctx} page={page} />}
        {toc && (
          <nav className="toc container" aria-label={c.onThisPage}>
            <h2 className="toc-heading">{c.onThisPage}</h2>
            <ol>
              {m.sections.map((s) => <li key={s.id}><a href={`#${s.id}`}>{s.heading}</a></li>)}
            </ol>
          </nav>
        )}
        {m.sections.map((s) => <SectionView key={s.id} ctx={ctx} page={page} section={s} />)}
        {page === 'vulnerability-disclosure' && <Engagements ctx={ctx} />}
        <Related ctx={ctx} page={page} />
      </main>
      <SiteFooter ctx={ctx} />
    </>
  );
}
