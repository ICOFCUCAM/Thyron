import type { ReactNode } from 'react';
import { Heading, type HeadingLevel } from './Card.js';

/** What to show when a list has nothing yet, and what the user can do about it. */
export function EmptyState({ title, description, action, headingLevel = 2 }: { title: ReactNode; description?: ReactNode; action?: ReactNode; headingLevel?: HeadingLevel }) {
  return (
    <div className="thy-empty">
      <Heading level={headingLevel} className="thy-empty__title">{title}</Heading>
      {description && <p className="thy-empty__description">{description}</p>}
      {action && <div className="thy-empty__action">{action}</div>}
    </div>
  );
}
