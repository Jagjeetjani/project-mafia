/// <reference types="vite/client" />

export interface UserSession {
  id: string | number;
  username: string;
  name: string;
  role: 'admin' | 'worker';
  specialty?: string;
  avatarColor?: string;
  active?: boolean;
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
