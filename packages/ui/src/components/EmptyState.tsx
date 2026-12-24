import type { ReactNode } from 'react';
import { Heading, type HeadingLevel } from './Card.js';
import { ShellIcon, type ShellIconName } from './shellIcons.js';

/**
 * What to show when a list has nothing yet, and what the user can do about
 * it: an icon, the title, an explanation and the first action. `icon`
 * picks a module icon (default an empty tray), or `false` for none.
 */
export function EmptyState({ title, description, action, headingLevel = 2, icon = 'empty' }: {
  title: ReactNode; description?: ReactNode; action?: ReactNode; headingLevel?: HeadingLevel; icon?: ShellIconName | false;
}) {
  return (
    <div className="thy-empty">
      {icon && <span className="thy-empty__icon" aria-hidden="true"><ShellIcon name={icon} className="thy-shell-icon" /></span>}
      <Heading level={headingLevel} className="thy-empty__title">{title}</Heading>
      {description && <p className="thy-empty__description">{description}</p>}
      {action && <div className="thy-empty__action">{action}</div>}
    </div>
  );
}
