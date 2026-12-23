import { Fragment, type ReactNode } from 'react';
import { format, formatDate, type Card, type Dynamic, type Link, type Section, type Status } from '../i18n';
import { DRAFT_PAGES, LEGAL_DRAFT_DATE, pageHref, type PageId } from '../site';
import { SiteFooter, SiteHeader, taglineLang, type PageContext } from './Layout';

/** Pages that open with the development-status notice. */
const NOTICE_PAGES: ReadonlySet<PageId> = new Set<PageId>(['home', 'platform', 'capabilities', 'editions', 'deployment', 'trust']);

/** Fills {name} placeholders with nodes (a link, for example). */
function rich(text: string, vars: Record<string, ReactNode>): ReactNode {
  const parts = text.split(/(\{\w+\})/g);
  return parts.map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part);
    return m && m[1]! in vars ? <Fragment key={i}>{vars[m[1]!]}</Fragment> : part;
  });
}

function Badge({ ctx, status }: { ctx: PageContext; status?: Status }) {
  if (!status) return null;
  return <span className={`badge badge-${status}`}>{ctx.messages.common.status[status]}</span>;
}

function Links({ ctx, links, primary }: { ctx: PageContext; links: Link[]; primary?: boolean }) {
  return (
    <p className="actions">
      {links.map((l, i) => (
        <a key={l.page} className={primary && i === 0 ? 'button button-primary' : 'button button-secondary'} href={pageHref(ctx.locale.code, l.page)}>
          {l.label}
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

function Cards({ ctx, cards, headingLevel }: { ctx: PageContext; cards: Card[]; headingLevel: 'h2' | 'h3' }) {
  const H = headingLevel;
  return (
    <ul className={`cards cards-${cards.length === 4 ? 4 : cards.length === 2 ? 2 : 3}`}>
      {cards.map((card) => (
        <li key={card.title} className="card">
          <H className="card-title">{card.title} <Badge ctx={ctx} status={card.status} /></H>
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

function SectionView({ ctx, section }: { ctx: PageContext; section: Section }) {
  const hid = `${section.id}-heading`;
  // Text-only sections set the heading beside the text on wide screens.
  const simple = !section.cards && !section.table;
  return (
    <section id={section.id} aria-labelledby={hid} className={`section${section.tone ? ` tone-${section.tone}` : ''}${simple ? ' section-simple' : ''}`}>
      <div className="container">
        <h2 id={hid}>{section.heading} <Badge ctx={ctx} status={section.status} /></h2>
        <div className="section-body">
        <div className="prose">
          {section.paragraphs?.map((p, i) => <p key={i}>{p}</p>)}
          {section.dynamic && <DynamicText ctx={ctx} dynamic={section.dynamic} />}
        </div>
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
        {section.cards && <Cards ctx={ctx} cards={section.cards} headingLevel="h3" />}
        {section.table && (
          <div className="table-wrap" role="region" aria-labelledby={`${section.id}-caption`} tabIndex={0}>
            <table>
              <caption id={`${section.id}-caption`}>{section.table.caption}</caption>
              <thead>
                <tr>{section.table.head.map((h) => <th key={h} scope="col">{h}</th>)}</tr>
              </thead>
              <tbody>
                {section.table.rows.map((row, r) => (
                  <tr key={r}>
                    {row.map((cell, c) => (c === 0 ? <th key={c} scope="row">{cell}</th> : <td key={c}>{cell}</td>))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {section.note && <p className="note">{section.note}</p>}
        {section.links && <Links ctx={ctx} links={section.links} />}
        </div>
      </div>
    </section>
  );
}

export function PageBody({ ctx, page }: { ctx: PageContext; page: PageId }) {
  const c = ctx.messages.common;
  const m = ctx.messages.pages[page];
  const isHome = page === 'home';
  const draft = DRAFT_PAGES.has(page);
  const toc = !isHome && m.sections.length >= 4;
  return (
    <>
      <a className="skip-link" href="#main">{c.skipToContent}</a>
      <SiteHeader ctx={ctx} current={page} />
      <main id="main" tabIndex={-1}>
        <div className={isHome ? 'hero hero-home' : 'hero'}>
          <div className="container">
            {!isHome && (
              <nav className="breadcrumb" aria-label={c.breadcrumbLabel}>
                <ol>
                  <li><a href={pageHref(ctx.locale.code, 'home')}>{c.nav.home}</a></li>
                  <li><a href={pageHref(ctx.locale.code, page)} aria-current="page">{c.nav[page]}</a></li>
                </ol>
              </nav>
            )}
            {m.hero.eyebrow && <p className="eyebrow">{m.hero.eyebrow}</p>}
            <h1 lang={m.hero.heading === c.tagline ? taglineLang(ctx) : undefined}>{m.hero.heading}</h1>
            <p className="lead">{m.hero.lead}</p>
            {m.hero.actions && <Links ctx={ctx} links={m.hero.actions} primary />}
            {draft && (
              <div className="draft-banner" role="note">
                <p><strong>{c.draftBanner}</strong></p>
                <p>{format(c.draftDated, { date: formatDate(LEGAL_DRAFT_DATE, ctx.locale.intl) })}</p>
              </div>
            )}
          </div>
        </div>
        {NOTICE_PAGES.has(page) && (
          <div className="status-notice" role="note">
            <div className="container"><p>{c.developmentNotice}</p></div>
          </div>
        )}
        {toc && (
          <nav className="toc container" aria-label={c.onThisPage}>
            <h2 className="toc-heading">{c.onThisPage}</h2>
            <ol>
              {m.sections.map((s) => <li key={s.id}><a href={`#${s.id}`}>{s.heading}</a></li>)}
            </ol>
          </nav>
        )}
        {m.sections.map((s) => <SectionView key={s.id} ctx={ctx} section={s} />)}
      </main>
      <SiteFooter ctx={ctx} />
    </>
  );
}
