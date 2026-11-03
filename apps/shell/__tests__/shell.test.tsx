import React from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, create } from "react-test-renderer";
import { Text } from "react-native";
import { Shell } from "../../../core/shell/src/Shell";

jest.mock("react-native-safe-area-context", () => {
  const actual = jest.requireActual("react-native-safe-area-context/jest/mock");

  return actual.default;
});

jest.mock("@react-native-async-storage/async-storage", () =>
  jest.requireActual("@react-native-async-storage/async-storage/jest/async-storage-mock"),
);

jest.mock("expo-updates", () => ({
  updateId: "11111111-1111-4111-8111-111111111111",
  runtimeVersion: "morph-sdk58-v2",
  isEnabled: false,
  isEmbeddedLaunch: true,
  isEmergencyLaunch: false,
}));

// React 19 requires this for renderer act() support.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => jest.restoreAllMocks());

test("S0 mounts; unavailable backend never reports a queued or running request", async () => {
  let tree;

  await act(async () => {
    tree = create(<Shell UserApp={() => <Text>S0 fixture</Text>} />);
  });

  expect(tree.root.findByProps({ children: "S0 fixture" })).toBeTruthy();
  const open = tree.root.findByProps({ testID: "morph-overlay" });
  await act(async () => open.props.onPress());
  const send = tree.root.findByProps({ testID: "request-submit" });
  expect(send.props.accessibilityState.disabled).toBe(true);
  expect(JSON.stringify(tree.toJSON())).toContain("İstek gönderilmedi; çalışan iş yok.");
  await act(async () => tree.unmount());
});

test("a UserApp render failure leaves fallback and shell overlay usable", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});

  function BrokenApp() {
    throw new Error("controlled render failure");
  }

  let tree;

  await act(async () => {
    tree = create(<Shell UserApp={BrokenApp} />);
  });

  expect(tree.root.findByProps({ testID: "user-app-fallback" })).toBeTruthy();
  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());
  expect(tree.root.findByProps({ testID: "running-update-id" })).toBeTruthy();
  await act(async () => tree.unmount());
});

test("closing and reopening the panel preserves the draft and leaves UserApp mounted", async () => {
  const unmounted = jest.fn();

  function App() {
    React.useEffect(() => unmounted, []);

    return <Text>interactive fixture</Text>;
  }

  let tree;

  await act(async () => {
    tree = create(<Shell UserApp={App} />);
  });

  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());

  await act(async () =>
    tree.root
      .findByProps({ accessibilityLabel: "Uygulama değişiklik isteği" })
      .props.onChangeText("Merhaba Fatih"),
  );

  await act(async () =>
    tree.root.findByProps({ accessibilityLabel: "Morph panelini kapat" }).props.onPress(),
  );

  expect(tree.root.findByProps({ testID: "morph-overlay" })).toBeTruthy();
  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());

  expect(
    tree.root.findByProps({ accessibilityLabel: "Uygulama değişiklik isteği" }).props.value,
  ).toBe("Merhaba Fatih");

  expect(unmounted).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});

function fakeAuthClient(initialSession = null, verified = true) {
  let session = initialSession;
  let listener = () => {};

  const user = { id: "fixture-user", email: "test@example.invalid" };

  const auth = {
    getSession: jest.fn(async () => ({ data: { session }, error: null })),
    getUser: jest.fn(async () =>
      verified
        ? { data: { user }, error: null }
        : { data: { user: null }, error: new Error("invalid token") },
    ),
    onAuthStateChange: jest.fn((callback) => {
      listener = callback;

      return { data: { subscription: { unsubscribe: jest.fn() } } };
    }),
    startAutoRefresh: jest.fn(),
    stopAutoRefresh: jest.fn(),
    signInWithPassword: jest.fn(async () => {
      session = { access_token: "fixture-token", user };
      listener("SIGNED_IN", session);

      return { data: { session }, error: null };
    }),
    signOut: jest.fn(async () => {
      session = null;
      listener("SIGNED_OUT", null);

      return { error: null };
    }),
  };

  return { auth, emit: (event, session) => listener(event, session) };
}

test("verified login mounts UserApp; signout removes it and backend stays disabled", async () => {
  const client = fakeAuthClient();
  let tree;

  await act(async () => {
    tree = create(
      <Shell
        authClient={client}
        UserApp={() => <Text testID="private-app">private fixture</Text>}
      />,
    );
  });

  expect(tree.root.findAllByProps({ testID: "private-app" })).toHaveLength(0);

  await act(async () => {
    tree.root.findByProps({ testID: "auth-email" }).props.onChangeText("test@example.invalid");
    tree.root.findByProps({ testID: "auth-password" }).props.onChangeText("fixture-password");
  });

  await act(async () => tree.root.findByProps({ testID: "auth-signin" }).props.onPress());
  expect(client.auth.getUser).toHaveBeenCalledWith("fixture-token");
  expect(tree.root.findByProps({ testID: "private-app" })).toBeTruthy();
  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());
  expect(tree.root.findByProps({ testID: "request-submit" }).props.disabled).toBe(true);
  await act(async () => tree.root.findByProps({ testID: "auth-signout" }).props.onPress());
  expect(tree.root.findAllByProps({ testID: "private-app" })).toHaveLength(0);
  await act(async () => tree.unmount());
});

test("a stored session must pass server verification before UserApp mounts", async () => {
  const client = fakeAuthClient({ access_token: "expired-token" }, false);
  let tree;

  await act(async () => {
    tree = create(
      <Shell authClient={client} UserApp={() => <Text testID="private-app">private</Text>} />,
    );
  });

  expect(client.auth.getUser).toHaveBeenCalledWith("expired-token");
  expect(tree.root.findAllByProps({ testID: "private-app" })).toHaveLength(0);
  expect(tree.root.findByProps({ testID: "auth-retry" })).toBeTruthy();
  await act(async () => tree.unmount());
});

test("a valid stored session restores the verified user", async () => {
  const client = fakeAuthClient({ access_token: "persisted-token" });
  let tree;

  await act(async () => {
    tree = create(
      <Shell authClient={client} UserApp={() => <Text testID="private-app">private</Text>} />,
    );
  });

  expect(client.auth.getUser).toHaveBeenCalledWith("persisted-token");
  expect(tree.root.findByProps({ testID: "private-app" })).toBeTruthy();
  await act(async () => tree.unmount());
  expect(client.auth.stopAutoRefresh).toHaveBeenCalled();
});

test("refreshing the same verified identity preserves UserApp state", async () => {
  const session = { access_token: "persisted-token", user: { id: "fixture-user" } };
  const client = fakeAuthClient(session);
  const mounted = jest.fn();
  const unmounted = jest.fn();

  function StatefulApp() {
    React.useEffect(() => {
      mounted();

      return unmounted;
    }, []);

    return <Text>stateful fixture</Text>;
  }

  let tree;

  await act(async () => {
    tree = create(<Shell authClient={client} UserApp={StatefulApp} />);
  });

  await act(async () =>
    client.emit("TOKEN_REFRESHED", { ...session, access_token: "refreshed-token" }),
  );

  expect(mounted).toHaveBeenCalledTimes(1);
  expect(unmounted).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});

test("authenticated mobile request opts into publishing and displays durable live events", async () => {
  const storage = AsyncStorage;
  await storage.clear();
  const id = "22222222-2222-4222-8222-222222222222";

  const fetchMock = jest.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => ({
    ok: true,
    json: async () =>
      options.method === "POST"
        ? { requestId: id }
        : String(url).includes("/events")
          ? { events: [{ id: 1, code: "tool_write_file", created_at: "2026-11-02T00:00:00Z" }] }
          : { status: "succeeded" },
  }));

  const client = fakeAuthClient({ access_token: "fixture-token" });
  let tree;

  await act(async () => {
    tree = create(<Shell authClient={client} UserApp={() => <Text>fixture</Text>} />);
  });

  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());

  await act(async () => {
    tree.root
      .findByProps({ accessibilityLabel: "Backend HTTPS adresi" })
      .props.onChangeText("https://test.example.invalid");

    tree.root
      .findByProps({ accessibilityLabel: "Uygulama değişiklik isteği" })
      .props.onChangeText("Sayaç ekle");
  });

  await act(async () => tree.root.findByProps({ testID: "request-submit" }).props.onPress());
  const [, options] = fetchMock.mock.calls[0];
  expect(options.headers.Authorization).toBe("Bearer fixture-token");

  expect(JSON.parse(options.body)).toMatchObject({
    publish: true,
    updateId: "11111111-1111-4111-8111-111111111111",
    request: "Sayaç ekle",
  });

  expect(JSON.stringify(tree.toJSON())).toContain("Kaynak yazılıyor");
  expect(JSON.stringify(tree.toJSON())).toContain("Tamamlandı. Aşağıdan");
  await act(async () => tree.unmount());
  fetchMock.mockClear();

  fetchMock.mockImplementation(async () => {
    throw new Error("offline after OTA restart");
  });

  await act(async () => {
    tree = create(<Shell authClient={client} UserApp={() => <Text>fixture</Text>} />);
  });

  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());
  expect(JSON.stringify(tree.toJSON())).toContain("Tamamlandı. Aşağıdan");
  expect(JSON.stringify(tree.toJSON())).toContain("Kaynak yazılıyor");
  expect(fetchMock).not.toHaveBeenCalled();

  await act(async () =>
    tree.root
      .findByProps({ accessibilityLabel: "Uygulama değişiklik isteği" })
      .props.onChangeText("Yeni istek"),
  );

  expect(tree.root.findByProps({ testID: "request-submit" }).props.disabled).toBe(false);
  await act(async () => tree.unmount());
  await storage.clear();
});

test("an old saved request offline stays unverified and its backend can be corrected without resubmission", async () => {
  await AsyncStorage.clear();
  const id = "33333333-3333-4333-8333-333333333333";

  await AsyncStorage.setItem(
    "morph.request.fixture-user",
    JSON.stringify({ url: "https://old.example.invalid", requestId: id }),
  );

  const fetchMock = jest.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).startsWith("https://old.")) {
      throw new Error("tunnel stopped");
    }

    return {
      ok: true,
      json: async () =>
        String(url).includes("/events")
          ? { events: [{ id: 1, code: "request_succeeded", created_at: "2026-11-02T00:00:00Z" }] }
          : { status: "succeeded" },
    };
  });

  let tree;

  await act(async () => {
    tree = create(
      <Shell
        authClient={fakeAuthClient({ access_token: "fixture-token" })}
        UserApp={() => <Text>fixture</Text>}
      />,
    );
  });

  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());
  expect(JSON.stringify(tree.toJSON())).toContain("Bağlantı bekleniyor…");
  expect(JSON.stringify(tree.toJSON())).not.toContain("Çalışıyor…");
  expect(tree.root.findByProps({ testID: "request-submit" }).props.disabled).toBe(true);
  const backend = tree.root.findByProps({ accessibilityLabel: "Backend HTTPS adresi" });
  expect(backend.props.editable).toBe(true);
  await act(async () => backend.props.onChangeText("https://new.example.invalid"));
  expect(JSON.stringify(tree.toJSON())).toContain("Tamamlandı. Aşağıdan");
  expect(fetchMock.mock.calls.every(([, options]) => options.method === "GET")).toBe(true);

  expect(JSON.parse(await AsyncStorage.getItem("morph.request.fixture-user"))).toMatchObject({
    requestId: id,
    status: "succeeded",
    url: "https://new.example.invalid",
  });

  await act(async () => tree.unmount());
  await AsyncStorage.clear();
});

test("mobile request rejects a non-HTTPS backend before transmitting a session", async () => {
  const storage = AsyncStorage;
  await storage.clear();

  const fetchMock = jest.spyOn(globalThis, "fetch").mockImplementation(async () => {
    throw new Error("unexpected_fetch");
  });

  let tree;

  await act(async () => {
    tree = create(
      <Shell
        authClient={fakeAuthClient({ access_token: "fixture-token" })}
        UserApp={() => <Text>fixture</Text>}
      />,
    );
  });

  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());

  await act(async () => {
    tree.root
      .findByProps({ accessibilityLabel: "Backend HTTPS adresi" })
      .props.onChangeText("http://test.example.invalid");

    tree.root
      .findByProps({ accessibilityLabel: "Uygulama değişiklik isteği" })
      .props.onChangeText("Sayaç ekle");
  });

  await act(async () => tree.root.findByProps({ testID: "request-submit" }).props.onPress());
  expect(fetchMock).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});
