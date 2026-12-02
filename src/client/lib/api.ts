import type { DatasetMeta, ValidationReport } from '@shared/types';

export class ApiError extends Error {
  constructor(message: string, public readonly status: number, public readonly body?: Record<string, unknown>) {
    super(message);
  }
}

async function handle<T>(res: Response): Promise<T> {
  if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
  let body: Record<string, unknown> | undefined;
  try {
    body = await res.json();
  } catch {
    /* non-JSON error */
  }
  if (res.status === 401 && !location.pathname.startsWith('/login')) window.dispatchEvent(new CustomEvent('hfi:unauthorized'));
  throw new ApiError((body?.error as string) ?? `Request failed (${res.status})`, res.status, body);
}

export const api = {
  get: <T>(url: string) => fetch(url, { credentials: 'same-origin' }).then((r) => handle<T>(r)),
  send: <T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown) =>
    fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }).then((r) => handle<T>(r)),
  upload: <T>(url: string, form: FormData) => fetch(url, { method: 'POST', credentials: 'same-origin', body: form }).then((r) => handle<T>(r)),
};

export interface ModuleData<T> {
  data: T;
  access: 'summary' | 'detail' | 'export';
  meta: DatasetMeta;
  validation: { status: ValidationReport['status']; summary: ValidationReport['summary'] };
}

const cache = new Map<string, Promise<ModuleData<unknown>>>();

export function fetchModuleData<T>(moduleId: string, datasetId?: number | null): Promise<ModuleData<T>> {
  const key = `${moduleId}:${datasetId ?? 'published'}`;
  if (!cache.has(key)) {
    const url = `/api/modules/${moduleId}/data${datasetId ? `?datasetId=${datasetId}` : ''}`;
    const p = fetch(url, { credentials: 'same-origin' }).then(async (res) => {
      if (!res.ok) await handle(res);
      const meta = JSON.parse(decodeURIComponent(res.headers.get('X-Dataset-Meta') ?? '%7B%7D')) as DatasetMeta;
      const validation = JSON.parse(decodeURIComponent(res.headers.get('X-Validation-Summary') ?? '%7B%7D'));
      const access = (res.headers.get('X-Access-Level') ?? 'export') as ModuleData<unknown>['access'];
      return { data: (await res.json()) as unknown, meta, validation, access };
    });
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return cache.get(key) as Promise<ModuleData<T>>;
}

export function invalidateModuleData(moduleId?: string) {
  for (const k of Array.from(cache.keys())) if (!moduleId || k.startsWith(moduleId + ':')) cache.delete(k);
}
