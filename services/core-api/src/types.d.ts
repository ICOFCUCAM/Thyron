import type { Principal } from './auth/principal';
import type { StaffPrincipal } from './auth/staff';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      principal?: Principal;
      staff?: StaffPrincipal;
      /** @SignedIn routes: a verified customer token, with no membership needed. */
      identity?: { subject: string; verifiedEmail: string | null; name: string | null };
    }
  }
}
export {};
