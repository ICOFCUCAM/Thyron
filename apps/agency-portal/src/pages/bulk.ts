import type { AccountType, SocialAccountCreate } from '../app/types.js';

export interface BulkLineError {
  /** 1-based line of the text. */
  line: number;
  problem: 'columns' | 'account_type' | 'unknown_platform' | 'rejected';
  field?: string;
}

const TYPES: readonly AccountType[] = ['official_page', 'organisation_profile', 'channel', 'professional_account'];

/**
 * Reads the bulk registration text: one account per line, fields separated
 * by tabs or commas: platform, account name, account type, public identity,
 * and optionally the platform's account id. Blank lines and lines starting
 * with # are ignored. All rows go in one request: the API registers all or none.
 */
export function parseBulk(text: string, workspaceId: string): { accounts: SocialAccountCreate[]; lines: number[]; errors: BulkLineError[] } {
  const accounts: SocialAccountCreate[] = [];
  const lines: number[] = [];
  const errors: BulkLineError[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const cols = (line.includes('\t') ? line.split('\t') : line.split(',')).map((c) => c.trim());
    if (cols.length < 4 || cols.length > 5 || cols.slice(0, 4).some((c) => !c)) { errors.push({ line: i + 1, problem: 'columns' }); return; }
    const [platform, account_name, account_type, public_identity, external] = cols as [string, string, string, string, string | undefined];
    if (!(TYPES as readonly string[]).includes(account_type)) { errors.push({ line: i + 1, problem: 'account_type' }); return; }
    accounts.push({ workspace_id: workspaceId, platform, account_name, account_type: account_type as AccountType, public_identity, ...(external ? { external_account_id: external } : {}) });
    lines.push(i + 1);
  });
  return { accounts, lines, errors };
}
