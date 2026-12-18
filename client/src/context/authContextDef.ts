import { createContext } from 'react';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  role?: string;
  profileImage?: string;
}

export interface RegisterRecoveryInput {
  securityQuestion?: string;
  securityAnswer?: string;
}

export interface AuthContextValue {
  currentUser: AuthUser | null;
  accessToken: string | null;
  authLoading: boolean;
  pendingRecoveryCode: string | null;
  dismissPendingRecoveryCode: () => void;
  applySessionUpdate: (accessToken: string, user: AuthUser) => void;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (
    username: string,
    email: string,
    password: string,
    recovery?: RegisterRecoveryInput,
  ) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshToken: () => Promise<string>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
