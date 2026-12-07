const TPV_API_BASE = String((import.meta as any).env?.VITE_TPV_API_URL || 'https://tpvbocadito.vercel.app').replace(/\/$/, '');

export interface TableQrOrderInput {
  tableId: string;
  tableName: string;
  customerName: string;
  customerPhone?: string;
  items: Array<{
    id: string;
    productId: string;
    name: string;
    qty: number;
    price: number;
    size: string;
    extras: Array<{ id: string; name: string; price: number }>;
  }>;
  total: number;
}

export interface TableQrOrderStatus {
  orderId: string;
  accessToken: string;
  status: 'pending' | 'approved' | 'rejected';
  message: string;
  updatedAt?: string;
}

async function parseApiResponse<T>(response: Response, fallback: string): Promise<T> {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || fallback);
  return data as T;
}

export async function createTableQrOrder(input: TableQrOrderInput): Promise<TableQrOrderStatus> {
  if (!input.tableId || !input.items.length || !Number.isFinite(input.total) || input.total < 0) {
    throw new Error('La mesa o el contenido de la comanda no son válidos.');
  }

  const response = await fetch(`${TPV_API_BASE}/api/qr-order`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input)
  });

  return parseApiResponse<TableQrOrderStatus>(response, 'No se pudo enviar la comanda al TPV.');
}

export async function getTableQrOrderStatus(orderId: string, accessToken: string): Promise<TableQrOrderStatus> {
  const response = await fetch(
    `${TPV_API_BASE}/api/qr-order/${encodeURIComponent(orderId)}?key=${encodeURIComponent(accessToken)}`
  );
  const latest = await parseApiResponse<Omit<TableQrOrderStatus, 'accessToken'>>(
    response,
    'No se pudo consultar el estado de la comanda.'
  );
  return { ...latest, accessToken };
}
