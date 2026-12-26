import { createSlice, PayloadAction } from '@reduxjs/toolkit';

interface User {
  _id: string;
  name: string;
  email: string;
  // One account, several roles. `role` is only the highest one, for display; permission checks use `roles`.
  roles: Array<'employee' | 'manager' | 'hr' | 'finance_manager' | 'admin'>;
  role: 'employee' | 'manager' | 'hr' | 'finance_manager' | 'admin';
  grievanceAccess?: 'handler' | 'summary' | null;
  supervisorLevel?: number;
  department?: string;
  isActive: boolean;
  assignedSupervisor1?: string;
  assignedSupervisor2?: string;
  lastLoginAt?: string;
  createdAt: string;
  updatedAt: string;
}

interface AuthState {
  user: User | null;
  accessToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  isInitialized: boolean;
  // Which workspace the menu shows: 'me' (own expenses, leave, timesheet) or one of the person's extra roles.
  workspace: string;
}

const initialState: AuthState = {
  user: null,
  accessToken: null,
  isAuthenticated: false,
  isLoading: false,
  error: null,
  isInitialized: false,
  workspace: 'me',
};

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    setTokens: (state, action: PayloadAction<{ user: User; accessToken: string; message?: string }>) => {
      state.accessToken = action.payload.accessToken;
      state.user = action.payload.user;
      state.isAuthenticated = true;
      state.error = null;
      state.isLoading = false;
      state.isInitialized = true;
      // The access token lives in memory only (never in localStorage, where a script injected into the page could read it).
      // After a reload the httpOnly refresh cookie gets a new one (see AuthInitializer).
    },
    setUser: (state, action: PayloadAction<User>) => {
      state.user = action.payload;
      state.isAuthenticated = true;
      state.error = null;
      state.isInitialized = true;
    },
    logout: (state) => {
      state.user = null;
      state.accessToken = null;
      state.isAuthenticated = false;
      state.error = null;
      state.isLoading = false;
      state.isInitialized = true;
      state.workspace = 'me';
    },
    setLoading: (state, action: PayloadAction<boolean>) => {
      state.isLoading = action.payload;
    },
    setError: (state, action: PayloadAction<string | null>) => {
      state.error = action.payload;
    },
    clearError: (state) => {
      state.error = null;
    },
    // The first sign-in check (a refresh using the cookie) has finished, whatever the result.
    markInitialized: (state) => {
      state.isInitialized = true;
    },
    setWorkspace: (state, action: PayloadAction<string>) => {
      state.workspace = action.payload;
    },
    updateProfile: (state, action: PayloadAction<Partial<User>>) => {
      if (state.user) state.user = { ...state.user, ...action.payload };
    },
  },
});

export const {
  setTokens,
  setUser,
  logout,
  setLoading,
  setError,
  clearError,
  markInitialized,
  setWorkspace,
  updateProfile
} = authSlice.actions;
export default authSlice.reducer;
