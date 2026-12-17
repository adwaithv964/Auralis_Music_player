import { useSyncExternalStore } from 'react';
import { connectivity, type ConnectivitySnapshot } from './connectivity';

const subscribe = (cb: () => void) => connectivity.subscribe(cb);
const getSnapshot = (): ConnectivitySnapshot => connectivity.getSnapshot();

export function useConnectivity(): ConnectivitySnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
