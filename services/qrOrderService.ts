import firebaseConfig from '../firebase-applet-config.json';

type AnonymousSession = {
  idToken: string;
  refreshToken: string;
  localId: string;
  expiresAt: number;
};

let anonymousSession: AnonymousSession | null = null;
let sessionPromise: Promise<AnonymousSession> | null = null;

const firestoreBase = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;
const authBase = 'https://identitytoolkit.googleapis.com/v1';

async function createAnonymousSession(): Promise<AnonymousSession> {
  const response = await fetch(`${authBase}/accounts:signUp?key=${firebaseConfig.apiKey}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ returnSecureToken: true })
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const code = data?.error?.message || 'AUTH_ERROR';
    if (code.includes('OPERATION_NOT_ALLOWED')) {
      throw new Error('La autenticación anónima de Firebase todavía no está activada. Hay que habilitarla para permitir comandas seguras desde la carta.');
    }
    throw new Error('No se pudo iniciar la sesión segura para enviar la comanda.');
  }

  anonymousSession = {
    idToken: data.idToken,
    refreshToken: data.refreshToken,
    localId: data.localId,
    expiresAt: Date.now() + Number(data.expiresIn || 3600) * 1000
  };
  return anonymousSession;
}

async function getAnonymousSession(): Promise<AnonymousSession> {
  if (anonymousSession && anonymousSession.expiresAt > Date.now() + 60_000) {
    return anonymousSession;
  }

  if (anonymousSession?.refreshToken) {
    const response = await fetch(`https://securetoken.googleapis.com/v1/token?key=${firebaseConfig.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: anonymousSession.refreshToken
      })
    });
    const data = await response.json().catch(() => ({}));
    if (response.ok && data.id_token) {
      anonymousSession = {
        idToken: data.id_token,
        refreshToken: data.refresh_token || anonymousSession.refreshToken,
        localId: data.user_id || anonymousSession.localId,
        expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000
      };
      return anonymousSession;
    }
  }

  if (!sessionPromise) {
    sessionPromise = createAnonymousSession().finally(() => { sessionPromise = null; });
  }
  return sessionPromise;
}

function toFirestoreValue(value: any): any {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'string') return { stringValue: value };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  }
  if (Array.isArray(value)) {
    return { arrayValue: { values: value.map(toFirestoreValue) } };
  }
  if (typeof value === 'object') {
    return {
      mapValue: {
        fields: Object.fromEntries(Object.entries(value).map(([key, item]) => [key, toFirestoreValue(item)]))
      }
    };
  }
  return { stringValue: String(value) };
}

function fromFirestoreValue(value: any): any {
  if (!value) return null;
  if ('stringValue' in value) return value.stringValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('booleanValue' in value) return value.booleanValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('nullValue' in value) return null;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(fromFirestoreValue);
  if ('mapValue' in value) {
    return Object.fromEntries(Object.entries(value.mapValue.fields || {}).map(([key, item]) => [key, fromFirestoreValue(item)]));
  }
  return null;
}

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
  status: 'pending' | 'approved' | 'rejected';
  message: string;
  updatedAt?: string;
}

export async function createTableQrOrder(input: TableQrOrderInput): Promise<TableQrOrderStatus> {
  if (!input.tableId || !input.items.length || !Number.isFinite(input.total) || input.total < 0) {
    throw new Error('La mesa o el contenido de la comanda no son válidos.');
  }

  const session = await getAnonymousSession();
  const orderId = crypto.randomUUID();
  const now = new Date().toISOString();
  const order = {
    id: orderId,
    customerUid: session.localId,
    tableId: input.tableId,
    tableName: input.tableName,
    customerName: input.customerName || 'Cliente en mesa',
    customerPhone: input.customerPhone || '',
    items: input.items,
    total: Math.round(input.total * 100) / 100,
    notes: '',
    status: 'pending',
    createdAt: now,
    updatedAt: now
  };

  const response = await fetch(`${firestoreBase}/qr_orders?documentId=${encodeURIComponent(orderId)}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${session.idToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      fields: Object.fromEntries(Object.entries(order).map(([key, value]) => [key, toFirestoreValue(value)]))
    })
  });

  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail?.error?.message || 'No se pudo enviar la comanda al TPV.');
  }

  return {
    orderId,
    status: 'pending',
    message: `Comanda enviada a la mesa ${input.tableName}. Esperando aprobación del camarero.`,
    updatedAt: now
  };
}

export async function getTableQrOrderStatus(orderId: string): Promise<TableQrOrderStatus> {
  const session = await getAnonymousSession();
  const response = await fetch(`${firestoreBase}/qr_orders/${encodeURIComponent(orderId)}`, {
    headers: { Authorization: `Bearer ${session.idToken}` }
  });

  if (!response.ok) {
    if (response.status === 404) throw new Error('No se encontró la comanda enviada.');
    throw new Error('No se pudo consultar el estado de la comanda.');
  }

  const data = await response.json();
  const fields = Object.fromEntries(Object.entries(data.fields || {}).map(([key, value]) => [key, fromFirestoreValue(value)]));
  const status = fields.status as TableQrOrderStatus['status'];
  const messages: Record<TableQrOrderStatus['status'], string> = {
    pending: 'Comanda enviada. Esperando confirmación del camarero…',
    approved: 'Comanda recibida por el camarero.',
    rejected: 'El camarero ha rechazado la comanda. Consulta con el personal.'
  };

  return {
    orderId,
    status,
    message: messages[status] || 'Estado de comanda actualizado.',
    updatedAt: fields.updatedAt
  };
}
