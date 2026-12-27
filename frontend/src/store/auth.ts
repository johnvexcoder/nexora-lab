import { create } from 'zustand';
import { endpoints } from '@/api/endpoints';
import { ApiError, setCsrfToken } from '@/api/client';
import { signInProblem } from '@/lib/signIn';
import type { MeResponse, Modes, Permission, PublicUser, TwoFactorMethod } from '@/types/auth';

/** `unreachable`: nobody answers, so who is signed in can't be known. */
export type AuthStatus = 'loading' | 'authenticated' | 'anonymous' | 'unreachable';

export interface LoginResult {
  ok: boolean;
  twoFactorRequired?: boolean;
  twoFactorToken?: string;
  twoFactorMethods?: TwoFactorMethod[];
  /** In words, for whoever tries to sign in. */
  error?: string;
}

interface AuthState {
  status: AuthStatus;
  user: PublicUser | null;
  permissions: Permission[];
  modes: Modes | null;
  csrf: string | null;
  /** The session ended while somebody was working. What they see stays until they sign in again. */
  expired: boolean;

  /** A request was refused: is anybody still signed in? */
  recheck: () => Promise<void>;
  bootstrap: () => Promise<void>;
  login: (
    username: string,
    password: string,
    twoFactorToken?: string,
    twoFactorCode?: string,
    twoFactorMethod?: TwoFactorMethod,
  ) => Promise<LoginResult>;
  logout: () => Promise<void>;
  setSession: (data: MeResponse) => void;
  clear: () => void;
  has: (permission: Permission) => boolean;
}

function applySession(state: AuthState, data: MeResponse): void {
  state.user = data.user;
  state.permissions = data.permissions;
  state.modes = data.modes;
  state.csrf = data.session?.csrf ?? state.csrf;
  state.status = 'authenticated';
  state.expired = false;
  setCsrfToken(state.csrf);
}

let rechecking = false;

export const useAuthStore = create<AuthState>((set, get) => ({
  status: 'loading',
  user: null,
  permissions: [],
  modes: null,
  csrf: null,
  expired: false,

  recheck: async () => {
    if (get().status !== 'authenticated' || rechecking) return;
    rechecking = true;
    try {
      await endpoints.auth.me();
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 401) return;
      // The person and their permissions stay, or the page behind the sign-in would change
      set({ status: 'anonymous', expired: true, csrf: null });
      setCsrfToken(null);
    } finally {
      rechecking = false;
    }
  },

  bootstrap: async () => {
    try {
      const data = await endpoints.auth.me();
      const state = get();
      applySession(state, data);
      set({ ...state });
    } catch (err) {
      // The proxy answers with 502 to 504 while the server behind it is away
      const silent = !(err instanceof ApiError) || (err.status >= 502 && err.status <= 504);
      set({ status: silent ? 'unreachable' : 'anonymous', user: null, permissions: [], modes: null, csrf: null });
      setCsrfToken(null);
    }
  },

  login: async (username, password, twoFactorToken, twoFactorCode, twoFactorMethod) => {
    try {
      const data = await endpoints.auth.login({
        username,
        password,
        twoFactorToken: twoFactorToken ?? undefined,
        twoFactorCode: twoFactorCode ?? undefined,
        twoFactorMethod: twoFactorMethod ?? undefined,
      });
      if (data.twoFactorRequired) {
        return { ok: false, twoFactorRequired: true, twoFactorToken: data.twoFactorToken, twoFactorMethods: data.twoFactorMethods };
      }
      const state = get();
      applySession(state, data as MeResponse);
      set({ ...state });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: signInProblem(err) };
    }
  },

  logout: async () => {
    try {
      await endpoints.auth.logout();
    } catch {
      /* ignore network errors on logout */
    }
    get().clear();
  },

  setSession: (data) => {
    const state = get();
    applySession(state, data);
    set({ ...state });
  },

  clear: () => {
    set({ expired: false, status: 'anonymous', user: null, permissions: [], modes: null, csrf: null });
    setCsrfToken(null);
  },

  has: (permission) => {
    const { permissions, user } = get();
    if (user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN') return true;
    return permissions.includes(permission);
  },
}));
