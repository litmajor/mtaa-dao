import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { AuthApiError, authClient } from "@/utils/authClient";

interface User {
  id: string;
  email: string | null;
  phone: string | null;
  username: string;
  name?: string | null;
  firstName: string;
  lastName: string;
  roles?: string | string[];
  role?: string;
  walletAddress?: string | null;
  isEmailVerified?: boolean;
  isPhoneVerified?: boolean;
  profilePicture?: string | null;
  // Optional extended properties used across the app
  isSuperUser?: boolean;
  currentDaoId?: string;
  daoId?: string;
  daos?: string[];
  token?: string | null;
}

interface AuthResponse {
  success: boolean;
  data?: {
    user: User;
    accessToken: string;
  };
  error?: {
    message: string;
  };
}

interface RegistrationResponse {
  success: boolean;
  message?: string;
  data?: {
    user?: User;
    csrfToken?: string;
  };
  error?: string | { message?: string };
}

export function useAuth() {
  // React Query's QueryClient typings in this repo are slightly different; narrow to any where we call imperative methods
  const queryClient = useQueryClient() as any;
  const navigate = useNavigate();



  const queryFn = async (): Promise<AuthResponse> => {
    try {
      // /api/auth/user responds with { success, data: { user } }; authClient unwraps `data`.
      const payload = await authClient.get<User | { user: User }>("/api/auth/user");
      const user = (payload as { user?: User })?.user ?? (payload as User);
      return {
        success: true,
        data: {
          user,
          accessToken: '', // No longer stored in memory; use cookies
        },
      };
    } catch (err) {
      if (err instanceof AuthApiError && err.statusCode === 401) {
        return { success: false };
      }
      throw err;
    }
  };

  // Build options as `any` to allow use of older/newer react-query option names
  const queryOptions: any = {
    queryKey: ["/api/auth/user"],
    queryFn,
    // A missing session is a normal signed-out state, not a transient query failure.
    retry: false,
    staleTime: 5 * 60 * 1000, // 5 minutes
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  };

  const { data: authData, isLoading, error } = useQuery<AuthResponse, unknown>(queryOptions as any);

  const loginMutation = useMutation({
    mutationFn: async ({ email, password }: { email: string; password: string }) => {
      // Login endpoint returns CSRF token in response + sets cookies
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: 'include',
        body: JSON.stringify({ email, password }),
      });

      if (!res.ok) {
        const error = await res.json();
        throw new Error(error.error || error.message || "Login failed");
      }

      return res.json();
    },
    onSuccess: (data) => {
      if (data.success && data.data?.user) {
        // Update React Query cache with user data
        const cacheData: AuthResponse = {
          success: true,
          data: {
            user: data.data.user,
            accessToken: '', // Tokens are in cookies now
          },
        };
        // QueryClient in some environments has different typings; call via any
        queryClient.setQueryData(["/api/auth/user"], cacheData);
      }
      navigate("/dashboard");
    },
  });

  const logoutMutation = useMutation({
    mutationFn: async () => {
      // Use authClient which ensures cookies are sent
      return authClient.post("/api/auth/logout", {});
    },
    onSuccess: () => {
      // Clear auth cache (logout also clears cookies via authClient)
      if (typeof queryClient.clear === 'function') queryClient.clear();
      else if (typeof queryClient.invalidateQueries === 'function') queryClient.invalidateQueries();
      navigate("/login");
    },
  });

  const registerMutation = useMutation({
    mutationFn: async ({ email, password, name, walletAddress }: {
      email: string;
      password: string;
      name: string;
      walletAddress?: string;
    }) => {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: 'include',
        body: JSON.stringify({ email, password, name, walletAddress }),
      });

      const payload = await res.json() as RegistrationResponse;
      if (!res.ok) {
        const message = typeof payload.error === 'string'
          ? payload.error
          : payload.error?.message;
        throw new Error(message || "Registration failed");
      }

      return payload;
    },
    onSuccess: (data) => {
      if (data.success && data.data?.user) {
        // Update React Query cache with user data
        const cacheData: AuthResponse = {
          success: true,
          data: {
            user: data.data.user,
            accessToken: '', // Tokens are in cookies now
          },
        };
        queryClient.setQueryData(["/api/auth/user"], cacheData);
        navigate("/dashboard");
      }
    },
  });

  return {
    user: authData?.data?.user ?? null,
    token: authData?.data?.accessToken ?? null,
    isLoading: isLoading,
    isAuthenticated: !!authData?.data?.user,
    // error from useQuery may be unknown; normalize safely
    error: ((error as any)?.message as string) || null,
    login: loginMutation.mutate,
    logout: logoutMutation.mutate,
    register: registerMutation.mutate,
    isLoginLoading: loginMutation.isPending,
    isLogoutLoading: logoutMutation.isPending,
    isRegisterLoading: registerMutation.isPending,
    registrationMessage: registerMutation.data?.message ?? null,
    registrationError: registerMutation.error instanceof Error
      ? registerMutation.error.message
      : null,
  };
}