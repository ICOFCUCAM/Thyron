import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useI18n } from '../i18n/ThyronProvider.js';
import { cx } from './util.js';

export interface TabItem {
  id: string;
  label: ReactNode;
  content: ReactNode;
  disabled?: boolean;
}

export interface TabsProps {
  tabs: readonly TabItem[];
  /** Accessible name of the tab list. */
  label: string;
  selectedId?: string;
  onChange?: (id: string) => void;
}

/**
 * Tabs (WAI-ARIA pattern, automatic activation). The arrow keys follow the
 * reading direction: in a right-to-left language the left arrow moves to the
 * next tab. Home and End go to the first and last.
 */
export function Tabs({ tabs, label, selectedId, onChange }: TabsProps) {
  const { locale } = useI18n();
  const base = `thy-tabs${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [own, setOwn] = useState(tabs.find((x) => !x.disabled)?.id);
  const current = selectedId ?? own;
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const enabled = tabs.filter((x) => !x.disabled);

  function select(id: string) {
    setOwn(id);
    onChange?.(id);
    refs.current.get(id)?.focus();
  }

  function onKeyDown(e: KeyboardEvent) {
    const i = enabled.findIndex((x) => x.id === current);
    const forward = locale.direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
    const back = locale.direction === 'rtl' ? 'ArrowRight' : 'ArrowLeft';
    let target: TabItem | undefined;
    if (e.key === forward) target = enabled[(i + 1) % enabled.length];
    else if (e.key === back) target = enabled[(i - 1 + enabled.length) % enabled.length];
    else if (e.key === 'Home') target = enabled[0];
    else if (e.key === 'End') target = enabled[enabled.length - 1];
    if (target) { e.preventDefault(); select(target.id); }
  }

  return (
    <div className="thy-tabs">
      <div role="tablist" aria-label={label} className="thy-tabs__list" onKeyDown={onKeyDown}>
        {tabs.map((tab) => {
          const selected = tab.id === current;
          return (
            <button
              key={tab.id}
              ref={(el) => { if (el) refs.current.set(tab.id, el); else refs.current.delete(tab.id); }}
              type="button"
              role="tab"
              id={`${base}-tab-${tab.id}`}
              aria-selected={selected}
              aria-controls={`${base}-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              disabled={tab.disabled}
              className={cx('thy-tabs__tab', selected && 'thy-tabs__tab--selected')}
              onClick={() => select(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.id}
          role="tabpanel"
          id={`${base}-panel-${tab.id}`}
          aria-labelledby={`${base}-tab-${tab.id}`}
          hidden={tab.id !== current}
          tabIndex={0}
          className="thy-tabs__panel"
        >
          {tab.id === current && tab.content}
        </div>
      ))}
    </div>
  );
}
