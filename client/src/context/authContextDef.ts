import { createContext } from 'react';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  role?: string;
  profileImage?: string;
}

export interface AuthContextValue {
  currentUser: AuthUser | null;
  accessToken: string | null;
  authLoading: boolean;
  login: (email: string, password: string) => Promise<AuthUser>;
  register: (username: string, email: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshToken: () => Promise<string>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
