import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppState } from "react-native";
import type { Session, User } from "@supabase/supabase-js";
import type { MobileAuthClient } from "./mobileAuth";

type AuthState =
  | { status: "unconfigured" | "loading" | "signedOut" | "error"; user: null }
  | { status: "signedIn"; user: User };

type AuthContextValue = AuthState & { client: MobileAuthClient | null; retry: () => void };

const AuthContext = createContext<AuthContextValue>({
  status: "unconfigured",
  user: null,
  client: null,
  retry: () => {},
});

export function AuthProvider({
  client,
  children,
}: {
  client: MobileAuthClient | null;
  children: ReactNode;
}) {
  const [state, setState] = useState<AuthState>({
    status: client ? "loading" : "unconfigured",
    user: null,
  });

  const generation = useRef(0);
  const mounted = useRef(false);

  const verify = useCallback(
    async (session: Session | null) => {
      if (!mounted.current) {
        return;
      }

      const current = ++generation.current;

      if (!session || !client) {
        setState({ status: client ? "signedOut" : "unconfigured", user: null });

        return;
      }

      // Refreshing the same verified user must preserve UserApp component state.
      setState((previous) =>
        previous.status === "signedIn" && previous.user.id === session.user.id
          ? previous
          : { status: "loading", user: null },
      );

      try {
        // Verify with the Auth server; stored session data alone is not identity proof.
        const { data, error } = await client.auth.getUser(session.access_token);

        if (!mounted.current || current !== generation.current) {
          return;
        }

        setState(
          error || !data.user
            ? { status: "error", user: null }
            : { status: "signedIn", user: data.user },
        );
      } catch {
        if (mounted.current && current === generation.current) {
          setState({ status: "error", user: null });
        }
      }
    },
    [client],
  );

  const retry = useCallback(() => {
    if (!client) {
      return;
    }

    const current = generation.current;
    setState({ status: "loading", user: null });

    void client.auth
      .getSession()
      .then(({ data, error }) => {
        if (!mounted.current || current !== generation.current) {
          return;
        }

        if (error) {
          setState({ status: "error", user: null });
        } else {
          void verify(data.session);
        }
      })
      .catch(() => {
        if (mounted.current && current === generation.current) {
          setState({ status: "error", user: null });
        }
      });
  }, [client, verify]);

  useEffect(() => {
    mounted.current = true;

    if (!client) {
      setState({ status: "unconfigured", user: null });

      return () => {
        mounted.current = false;
        generation.current++;
      };
    }

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((_event, session) => {
      // getUser receives an explicit JWT and doesn't wait for the session storage lock.
      void verify(session);
    });

    retry();

    const refresh = (state: string | null | undefined) => {
      if (state === "active") {
        client.auth.startAutoRefresh();
      } else {
        client.auth.stopAutoRefresh();
      }
    };

    refresh(AppState.currentState);
    const listener = AppState.addEventListener("change", refresh);

    return () => {
      mounted.current = false;
      generation.current++;
      subscription.unsubscribe();
      listener.remove();
      client.auth.stopAutoRefresh();
    };
  }, [client, retry, verify]);

  return (
    <AuthContext.Provider value={{ ...state, client, retry }}>{children}</AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

/** The shell shows the sign-in screen (and no Morph overlay) in every state except these two. */
export function isPastSignIn(status: AuthState["status"]) {
  return status === "unconfigured" || status === "signedIn";
}
