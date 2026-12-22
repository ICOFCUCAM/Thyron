import { useId, type ReactNode } from 'react';
import { cx } from './util.js';

export type HeadingLevel = 2 | 3 | 4;

export function Heading({ level, id, className, children }: { level: HeadingLevel; id?: string; className?: string; children: ReactNode }) {
  const H = `h${level}` as const;
  return <H id={id} className={className}>{children}</H>;
}

export interface CardProps {
  title?: ReactNode;
  headingLevel?: HeadingLevel;
  /** Controls at the end of the card header. */
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** A titled region of a page. */
export function Card({ title, headingLevel = 2, actions, children, className }: CardProps) {
  const id = useId();
  return (
    <section className={cx('thy-card', className)} aria-labelledby={title ? id : undefined}>
      {(title || actions) && (
        <div className="thy-card__header">
          {title && <Heading level={headingLevel} id={id} className="thy-card__title">{title}</Heading>}
          {actions && <div className="thy-card__actions">{actions}</div>}
        </div>
      )}
      <div className="thy-card__body">{children}</div>
    </section>
  );
}
