import { Button, useI18n } from '@thyron/ui';
import { useState } from 'react';
import { useSession } from '../../app/session.js';
import { asDocument } from '../../lib/document.js';
import { useMediaUrls } from '../../lib/media.js';
import type { ItemContext } from '../ContentDetail.js';
import { DocumentView } from './DocumentView.js';
import { EditorTab } from './EditorTab.js';
import { RequestReviewForm } from './ReviewTab.js';

/**
 * The current version's text, formatted; editing opens the co-editor (M21:
 * the working draft shared by every editor), whose saving writes a new
 * version: earlier versions stay. (Before M21 editing was one plain text
 * field; the co-editor replaces it and keeps plain text as paragraphs.)
 */
export function TextTab({ ctx }: { ctx: ItemContext }) {
  const { t } = useI18n();
  const { api, can } = useSession();
  const { item } = ctx;
  const v = item.current_version;
  const [editing, setEditing] = useState(false);
  const editable = can('appendContentDraftUpdate') && item.status === 'draft';
  const doc = asDocument(v?.document);
  const urls = useMediaUrls(api, doc ? doc.blocks.flatMap((b) => (b.type === 'media' ? [b.media_id] : [])) : [], !!doc);

  if (editing) return <div className="cp-stack"><EditorTab ctx={ctx} onDone={() => setEditing(false)} /><div className="cp-row"><Button onClick={() => setEditing(false)}>{t('app.studio.closeEditor')}</Button></div></div>;
  return (
    <div className="cp-stack">
      {v ? (
        <article className="cp-text" lang={v.language}>
          <h2 className="cp-text__title">{v.title?.trim() || t('app.content.untitled')}</h2>
          {v.ai_generated && <p className="cp-notice">{t('app.ai.versionDisclosure', { label: v.disclosure_label ?? '' })}</p>}
          {doc ? <DocumentView doc={doc} mediaUrl={(m) => urls.get(m)} />
            : <div className="cp-text__body">{v.body?.trim() ? v.body : <span className="cp-muted">{t('app.content.noBody')}</span>}</div>}
        </article>
      ) : <p className="cp-muted">{t('app.content.noVersion')}</p>}
      <div className="cp-row">
        {editable && <Button onClick={() => setEditing(true)}>{t('app.studio.openEditor')}</Button>}
      </div>
      {item.status === 'draft' && can('requestReview') && v && <RequestReviewForm ctx={ctx} />}
    </div>
  );
}
