import { Check, X } from 'lucide-react';
import { memoryPreferenceStore } from '@thyron/web-core';
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { useShell } from './AppShell.js';
import { cx } from './util.js';

export interface ChecklistStep {
  /** Short and stable (a few letters): kept in the person's preferences. */
  id: string;
  label: ReactNode;
  description?: ReactNode;
  /** The page where the step is done. */
  href?: string;
  /** Done according to the application's data; otherwise the person ticks it. */
  done?: boolean;
}

/**
 * A first-run checklist for a role: the few things this person can do
 * first, each linking to its page, with progress. Give it only steps the
 * person's roles and modules allow. Steps are done by the data or ticked
 * by the person; the list can be dismissed. Both are remembered per person
 * (the shell's preference store) under `checklist.<id>`.
 */
export function FirstRunChecklist({ id, title, intro, steps, headingLevel = 2 }: {
  id: string; title: ReactNode; intro?: ReactNode; steps: readonly ChecklistStep[]; headingLevel?: 2 | 3;
}) {
  const { t, fmt } = useI18n();
  const shell = useShell();
  const fallback = useMemo(() => memoryPreferenceStore(), []);
  const store = shell?.prefs.store ?? fallback;
  const key = `checklist.${id}`;
  const headingId = useId();
  const parse = () => store.get(key);
  const [value, setValue] = useState<string | null>(parse);
  useEffect(() => { setValue(parse()); }, [store, key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (value === 'dismissed' || steps.length === 0) return null;
  const ticked = new Set((value ?? '').split(',').filter(Boolean));
  const isDone = (s: ChecklistStep) => s.done === true || ticked.has(s.id);
  const done = steps.filter(isDone).length;
  const save = (v: string | null) => { store.set(key, v); setValue(v); };
  const toggle = (s: ChecklistStep) => {
    const next = new Set(ticked);
    if (next.has(s.id)) next.delete(s.id); else next.add(s.id);
    save([...next].join(',') || null);
  };
  const H = headingLevel === 2 ? 'h2' : 'h3';

  return (
    <section className="thy-checklist" aria-labelledby={headingId}>
      <div className="thy-checklist__head">
        <div>
          <H id={headingId} className="thy-checklist__title">{title}</H>
          {intro && <p className="thy-checklist__intro">{intro}</p>}
        </div>
        <button type="button" className="thy-icon-button" onClick={() => save('dismissed')} aria-label={t('ui.checklist.dismiss')}>
          <X aria-hidden="true" focusable="false" size={18} />
        </button>
      </div>
      <p className="thy-checklist__progress">
        <span>{t('ui.checklist.progress', { done: fmt.number(done), total: fmt.number(steps.length) })}</span>
        <progress className="thy-checklist__bar" max={steps.length} value={done} aria-hidden="true" />
      </p>
      <ol className="thy-checklist__steps">
        {steps.map((s) => {
          const d = isDone(s);
          return (
            <li key={s.id} className={cx('thy-checklist__step', d && 'thy-checklist__step--done')}>
              {s.done === undefined
                ? (
                  <button type="button" className="thy-checklist__mark thy-checklist__mark--button" aria-pressed={ticked.has(s.id)} onClick={() => toggle(s)}>
                    {d && <Check aria-hidden="true" size={14} focusable="false" />}
                    <span className="thy-visually-hidden">{t('ui.checklist.markDone')}{': '}{typeof s.label === 'string' ? s.label : ''}</span>
                  </button>
                )
                : <span className="thy-checklist__mark" aria-hidden="true">{d && <Check size={14} focusable="false" />}</span>}
              <span className="thy-checklist__text">
                {s.href ? <a className="thy-link thy-checklist__label" href={s.href}>{s.label}</a> : <span className="thy-checklist__label">{s.label}</span>}
                {d && <span className="thy-visually-hidden"> {t('ui.checklist.doneSuffix')}</span>}
                {s.description && <span className="thy-checklist__description">{s.description}</span>}
              </span>
            </li>
          );
        })}
      </ol>
      {done === steps.length && (
        <p className="thy-checklist__complete" role="status">
          {t('ui.checklist.complete')}{' '}
          <button type="button" className="thy-button thy-button--secondary thy-button--small" onClick={() => save('dismissed')}>{t('ui.checklist.hide')}</button>
        </p>
      )}
    </section>
  );
}
