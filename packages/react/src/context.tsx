import type { RegbyClient } from '@regby/sdk/client';
import { createContext, useContext, type ReactElement, type ReactNode } from 'react';

/** Undefined: no provider, a wiring mistake. Null: a provider while signed out. */
const RegbyContext = createContext<RegbyClient | null | undefined>(undefined);

export interface RegbyProviderProps {
  /**
   * The signed-in identity's client, or null while signed out. The app
   * creates it and closes it on sign-out; the hooks only borrow it.
   */
  client: RegbyClient | null;
  children?: ReactNode;
}

export function RegbyProvider({ client, children }: RegbyProviderProps): ReactElement {
  return <RegbyContext.Provider value={client}>{children}</RegbyContext.Provider>;
}

/** The provider's client, or null while signed out. */
export function useRegbyClient(): RegbyClient | null {
  const client = useContext(RegbyContext);
  if (client === undefined) throw new Error('ReGBY hooks need a <RegbyProvider> above them');
  return client;
}
