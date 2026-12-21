import type { Principal } from './auth/principal';
import type { StaffPrincipal } from './auth/staff';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      principal?: Principal;
      staff?: StaffPrincipal;
    }
  }
}
export {};
