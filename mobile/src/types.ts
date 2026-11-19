export type Category = {
  id: string;
  name: string;
  slug: string;
};

export type Product = {
  id: string;
  category_id: string;
  slug: string;
  name: string;
  description: string;
  price: number;
  available: boolean;
};

export type OrderStatus = 'pending' | 'preparing' | 'ready' | 'delivered';

export type SavedOrderRef = {
  id: string;
  order_number: number;
};

export type TrackedOrder = {
  id: string;
  order_number: number;
  customer_name: string;
  status: OrderStatus;
  total_amount: number;
  created_at: string;
  status_updated_at: string;
  items: {
    product_name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }[];
};
