import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ApiError, fetchModuleData, type ModuleData } from './api';

export type LoadState<T> =
  | { status: 'loading' }
  | { status: 'empty'; message: string }
  | { status: 'error'; message: string }
  | { status: 'ready'; value: ModuleData<T>; preview: boolean };

/** Loads the published dataset (or an admin preview via ?preview=<datasetId>). */
export function useModuleData<T>(moduleId: string): LoadState<T> {
  const [params] = useSearchParams();
  const preview = params.get('preview');
  const [state, setState] = useState<LoadState<T>>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    setState({ status: 'loading' });
    fetchModuleData<T>(moduleId, preview ? Number(preview) : null)
      .then((value) => alive && setState({ status: 'ready', value, preview: !!preview }))
      .catch((e: ApiError) => {
        if (!alive) return;
        if (e.status === 404 && e.body?.code === 'NO_DATA') setState({ status: 'empty', message: e.message });
        else setState({ status: 'error', message: e.message });
      });
    return () => {
      alive = false;
    };
  }, [moduleId, preview]);
  return state;
}
