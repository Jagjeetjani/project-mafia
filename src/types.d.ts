/// <reference types="vite/client" />

export type UserRole = 'admin' | 'worker';
export type AccountStatus = 'pending' | 'approved' | 'rejected' | 'disabled';

export interface UserSession {
  id: string | number;
  uid: string;
  email: string;
  username: string;
  fullName: string;
  name: string;
  role: UserRole | null;
  status: AccountStatus;
  teamMemberId?: string | number | null;
  specialty?: string;
  avatarColor?: string;
  active?: boolean;
  cachedOffline?: boolean;
  createdAt?: string | null;
  approvedAt?: string | null;
  approvedBy?: string | null;
  updatedAt?: string | null;
}

export interface RegistrationRequest {
  uid: string;
  email: string;
  username: string;
  fullName: string;
  status: AccountStatus;
  role?: UserRole | null;
  requestedRole?: UserRole;
  assignedRole?: UserRole | null;
  teamMemberId?: string | number | null;
  specialty?: string;
  createdAt: string;
  approvedAt?: string | null;
  approvedBy?: string | null;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  actorUid: string;
  actorName?: string;
  actorEmail: string;
  targetUid: string;
  targetEmail?: string;
  targetUsername?: string;
  targetName?: string;
  previousRole?: UserRole | null;
  newRole?: UserRole | null;
  previousStatus?: AccountStatus | null;
  newStatus?: AccountStatus | null;
  note?: string;
  createdAt?: string;
  timestamp?: string;
}

export interface CatalogItem {
  id: number | string;
  name: string;
  category?: string;
  unit_price_excl_tax?: number;
  wholesale_unit_cost?: number;
  gst_rate?: number;
  margin_pct?: number;
  unit_profit?: number;
  pricing_notes?: string;
}

export interface ProjectRecipe {
  id: string;
  name: string;
  category?: string;
  defaultPayment?: number;
  components: Array<{ name: string; qty: number }>;
}
