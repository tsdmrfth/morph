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
  __esModule: true,
  updateId: "11111111-1111-4111-8111-111111111111",
  runtimeVersion: "morph-sdk58-v2",
  isEnabled: false,
  UpdateInfoType: { NEW: "new", ROLLBACK: "rollback" },
  fetchUpdateAsync: jest.fn(async () => ({ isNew: true })),
  reloadAsync: jest.fn(async () => {}),
  checkForUpdateAsync: jest.fn(async () => ({ isAvailable: false })),
  useUpdates: jest.fn(() => ({
    currentlyRunning: { updateId: "11111111-1111-4111-8111-111111111111", isEmbeddedLaunch: true },
    isUpdateAvailable: false,
    isUpdatePending: false,
  })),
  isEmbeddedLaunch: true,
  isEmergencyLaunch: false,
}));

// React 19 requires this for renderer act() support.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => jest.restoreAllMocks());

function renderedText(tree) {
  const text = (node) =>
    typeof node === "string"
      ? node
      : Array.isArray(node)
        ? node.map(text).join(" ")
        : node
          ? text(node.children)
          : "";

  return text(tree.toJSON());
}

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
  expect(tree.root.findAllByProps({ testID: "request-status" })).toHaveLength(0);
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

  await act(async () =>
    tree.root.findByProps({ accessibilityLabel: "Collapse Morph" }).props.onLongPress(),
  );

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
      .findByProps({ accessibilityLabel: "App change request" })
      .props.onChangeText("Hello world"),
  );

  await act(async () => tree.root.findByProps({ testID: "request-settings" }).props.onPress());

  expect(tree.root.findByProps({ testID: "settings-sheet" }).props.presentationStyle).toBe(
    "fullScreen",
  );

  expect(tree.root.findByProps({ testID: "settings-sheet" }).props.visible).toBe(true);

  expect(tree.root.findByProps({ accessibilityLabel: "App change request" }).props.value).toBe(
    "Hello world",
  );

  await act(async () =>
    tree.root.findByProps({ accessibilityLabel: "Close settings" }).props.onPress(),
  );

  await act(async () =>
    tree.root.findByProps({ accessibilityLabel: "Close Morph" }).props.onPress(),
  );

  expect(tree.root.findByProps({ testID: "morph-overlay" })).toBeTruthy();
  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());

  expect(tree.root.findByProps({ accessibilityLabel: "App change request" }).props.value).toBe(
    "Hello world",
  );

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
  // The sign-in screen stands alone: no Morph launcher until the user is signed in.
  expect(tree.root.findAllByProps({ testID: "morph-overlay" })).toHaveLength(0);

  await act(async () => {
    tree.root.findByProps({ testID: "auth-email" }).props.onChangeText("test@example.invalid");
    tree.root.findByProps({ testID: "auth-password" }).props.onChangeText("fixture-password");
  });

  await act(async () => tree.root.findByProps({ testID: "auth-signin" }).props.onPress());
  expect(client.auth.getUser).toHaveBeenCalledWith("fixture-token");
  expect(tree.root.findByProps({ testID: "private-app" })).toBeTruthy();
  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());
  expect(tree.root.findByProps({ testID: "request-submit" }).props.disabled).toBe(true);

  await act(async () =>
    tree.root.findByProps({ accessibilityLabel: "Collapse Morph" }).props.onLongPress(),
  );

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

test("authenticated mobile request publishes and shows only its current durable status", async () => {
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

  await act(async () =>
    tree.root.findByProps({ accessibilityLabel: "Collapse Morph" }).props.onLongPress(),
  );

  await act(async () => {
    tree.root
      .findByProps({ accessibilityLabel: "Backend HTTPS address" })
      .props.onChangeText("https://test.example.invalid");

    tree.root
      .findByProps({ accessibilityLabel: "App change request" })
      .props.onChangeText("Add a counter");
  });

  await act(async () => tree.root.findByProps({ testID: "request-submit" }).props.onPress());
  const [, options] = fetchMock.mock.calls[0];
  expect(options.headers.Authorization).toBe("Bearer fixture-token");

  expect(JSON.parse(options.body)).toMatchObject({
    publish: true,
    updateId: "11111111-1111-4111-8111-111111111111",
    request: "Add a counter",
  });

  expect(renderedText(tree)).not.toContain("Updating your app…");
  expect(tree.root.findAllByProps({ testID: "request-status" })).toHaveLength(0);
  await act(async () => tree.unmount());
  fetchMock.mockClear();

  fetchMock.mockImplementation(async () => {
    throw new Error("offline after OTA restart");
  });

  await act(async () => {
    tree = create(<Shell authClient={client} UserApp={() => <Text>fixture</Text>} />);
  });

  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());
  expect(tree.root.findAllByProps({ testID: "request-status" })).toHaveLength(0);
  expect(renderedText(tree)).not.toContain("Updating your app…");
  expect(tree.root.findAllByProps({ testID: "request-status" })).toHaveLength(0);
  expect(fetchMock).not.toHaveBeenCalled();

  await act(async () =>
    tree.root
      .findByProps({ accessibilityLabel: "App change request" })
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
  expect(renderedText(tree)).toContain("Waiting for a connection…");
  expect(renderedText(tree)).not.toContain("Sending your request…");
  expect(tree.root.findByProps({ testID: "request-submit" }).props.disabled).toBe(true);

  await act(async () =>
    tree.root.findByProps({ accessibilityLabel: "Collapse Morph" }).props.onLongPress(),
  );

  const backend = tree.root.findByProps({ accessibilityLabel: "Backend HTTPS address" });
  expect(backend.props.editable).toBe(true);
  await act(async () => backend.props.onChangeText("https://new.example.invalid"));
  expect(tree.root.findAllByProps({ testID: "request-status" })).toHaveLength(0);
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

  await act(async () =>
    tree.root.findByProps({ accessibilityLabel: "Collapse Morph" }).props.onLongPress(),
  );

  await act(async () => {
    tree.root
      .findByProps({ accessibilityLabel: "Backend HTTPS address" })
      .props.onChangeText("http://test.example.invalid");

    tree.root
      .findByProps({ accessibilityLabel: "App change request" })
      .props.onChangeText("Add a counter");
  });

  await act(async () => tree.root.findByProps({ testID: "request-submit" }).props.onPress());
  expect(fetchMock).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});

test("the composer replaces the current status instead of rendering event history", async () => {
  await AsyncStorage.clear();
  const id = "44444444-4444-4444-8444-444444444444";

  await AsyncStorage.setItem(
    "morph.request.fixture-user",
    JSON.stringify({ url: "https://test.example.invalid", requestId: id }),
  );

  jest.spyOn(globalThis, "fetch").mockImplementation(async (url) => ({
    ok: true,
    json: async () =>
      String(url).includes("/events")
        ? {
            events: [
              { id: 1, code: "request_queued", created_at: "2026-11-03T00:00:00Z" },
              { id: 2, code: "tool_write_file", created_at: "2026-11-03T00:00:01Z" },
            ],
          }
        : { status: "running" },
  }));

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
  const rendered = renderedText(tree);
  expect(rendered).toContain("Updating your app…");
  expect(rendered).not.toContain("Request queued");
  expect(rendered).not.toContain("00:00:01");
  expect(tree.root.findAllByProps({ accessibilityLabel: "Backend HTTPS address" })).toHaveLength(0);
  await act(async () => tree.unmount());
  await AsyncStorage.clear();
});

test("version history reads only the owner's platform and distinguishes published from installed", async () => {
  await AsyncStorage.clear();
  const client = fakeAuthClient({ access_token: "fixture-token" });

  const base = {
    snapshot_id: "snapshot",
    status: "succeeded",
    publication_state: "published",
    created_at: "2026-11-04T10:00:00Z",
    operation: "publish",
    app_snapshots: { request_summary: "Home screen edited" },
  };

  const query = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    range: jest.fn().mockReturnThis(),
    abortSignal: jest.fn().mockResolvedValue({
      data: [
        {
          ...base,
          id: "current-build",
          publication_result: { id: "11111111-1111-4111-8111-111111111111" },
        },
        { ...base, id: "older-build", publication_result: { id: "older-update" } },
        {
          ...base,
          id: "failed-build",
          status: "failed",
          publication_state: "none",
          publication_result: null,
        },
      ],
      error: null,
    }),
  };

  client.from = jest.fn(() => query);
  let tree;

  await act(async () => {
    tree = create(<Shell authClient={client} UserApp={() => <Text>fixture</Text>} />);
  });

  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());
  await act(async () => tree.root.findByProps({ testID: "request-settings" }).props.onPress());
  await act(async () => tree.root.findByProps({ accessibilityLabel: "Versions" }).props.onPress());
  expect(client.from).toHaveBeenCalledWith("builds");
  expect(query.eq).toHaveBeenCalledWith("user_id", "fixture-user");
  expect(query.eq).toHaveBeenCalledWith("platform", "ios");

  expect(
    tree.root
      .findByProps({ testID: "version-current-build" })
      .findByProps({ children: "On this device" }),
  ).toBeTruthy();

  expect(
    tree.root.findByProps({ testID: "version-older-build" }).findByProps({ children: "Published" }),
  ).toBeTruthy();

  expect(
    tree.root.findByProps({ testID: "version-failed-build" }).findByProps({ children: "Failed" }),
  ).toBeTruthy();

  await act(async () => tree.unmount());
});

test("version history reports read failures instead of claiming an empty history", async () => {
  await AsyncStorage.clear();
  const client = fakeAuthClient({ access_token: "fixture-token" });

  const query = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    range: jest.fn().mockReturnThis(),
    abortSignal: jest.fn().mockResolvedValue({ data: null, error: new Error("offline") }),
  };

  client.from = jest.fn(() => query);
  let tree;

  await act(async () => {
    tree = create(<Shell authClient={client} UserApp={() => <Text>fixture</Text>} />);
  });

  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());
  await act(async () => tree.root.findByProps({ testID: "request-settings" }).props.onPress());
  await act(async () => tree.root.findByProps({ accessibilityLabel: "Versions" }).props.onPress());
  expect(renderedText(tree)).toContain("Unable to refresh versions.");
  expect(renderedText(tree)).not.toContain("No versions yet.");
  await act(async () => tree.unmount());
});

test.each([
  ["available", "new-update", true, false, "Update available"],
  ["downloaded", "new-update", true, true, "Restart to apply"],
  ["already running", "11111111-1111-4111-8111-111111111111", true, true, null],
  ["up to date", "new-update", false, false, null],
])("composer reflects native OTA state: %s", async (_, id, available, pending, message) => {
  const updates = jest.requireMock("expo-updates");
  const original = updates.useUpdates.getMockImplementation();
  updates.isEnabled = true;
  updates.fetchUpdateAsync.mockClear();
  updates.reloadAsync.mockClear();

  updates.useUpdates.mockReturnValue({
    currentlyRunning: { updateId: "11111111-1111-4111-8111-111111111111" },
    isUpdateAvailable: available,
    isUpdatePending: pending,
    availableUpdate: { type: "new", updateId: id },
    downloadedUpdate: { type: "new", updateId: id },
  });

  let tree;

  try {
    await act(async () => {
      tree = create(<Shell UserApp={() => <Text>fixture</Text>} />);
    });

    await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());

    if (message) {
      expect(renderedText(tree)).toContain(message);

      await act(async () =>
        tree.root.findByProps({ accessibilityLabel: "Update app" }).props.onPress(),
      );

      expect(updates.fetchUpdateAsync).toHaveBeenCalledTimes(pending ? 0 : 1);
      expect(updates.reloadAsync).toHaveBeenCalledTimes(1);
    } else {
      expect(tree.root.findAllByProps({ testID: "request-status" })).toHaveLength(0);
    }
  } finally {
    if (tree) {
      await act(async () => tree.unmount());
    }

    updates.isEnabled = false;
    updates.useUpdates.mockImplementation(original);
  }
});

const askingFetch = (id, state) =>
  jest.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    const path = String(url);

    if (options.method === "POST") {
      return path.endsWith("/requests")
        ? { ok: true, json: async () => ({ requestId: id }) }
        : { ok: true, json: async () => ({ requestId: id }) };
    }

    return {
      ok: true,
      json: async () =>
        path.includes("/events")
          ? {
              events: [
                { id: 1, code: "request_awaiting_user", created_at: "2026-11-09T00:00:00Z" },
              ],
            }
          : state(),
    };
  });

async function openPanel(storedStatus) {
  await AsyncStorage.clear();
  const id = "55555555-5555-4555-8555-555555555555";

  await AsyncStorage.setItem(
    "morph.request.fixture-user",
    JSON.stringify({ url: "https://test.example.invalid", requestId: id, status: storedStatus }),
  );

  return id;
}

test("a paused request shows its fixed-word question, takes an answer and can be cancelled", async () => {
  const id = await openPanel("queued");

  const fetchMock = askingFetch(id, () => ({
    status: "awaiting_user",
    clarification: {
      reasons: ["missing_detail", "not-a-reason"],
      awaiting_until: "2026-11-09T02:00:00Z",
    },
  }));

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
  expect(renderedText(tree)).toContain("Could you add a little more detail?");
  expect(renderedText(tree)).not.toContain("not-a-reason");

  const input = tree.root.findByProps({ accessibilityLabel: "Answer to Morph" });
  await act(async () => input.props.onChangeText("The blue button on the home screen"));
  await act(async () => tree.root.findByProps({ testID: "request-submit" }).props.onPress());

  const posted = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/answer"));
  expect(posted).toBeTruthy();
  expect(JSON.parse(posted[1].body)).toEqual({ answer: "The blue button on the home screen" });

  fetchMock.mockClear();

  askingFetch(id, () => ({
    status: "awaiting_user",
    clarification: { reasons: ["ambiguous_target"] },
  }));

  await act(async () => tree.root.findByProps({ testID: "request-cancel" }).props.onPress());
  const cancelled = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/cancel"));
  expect(cancelled).toBeTruthy();

  await act(async () => tree.unmount());
  await AsyncStorage.clear();
});

test("a backend that does not allow questions gets the plain request instead", async () => {
  await AsyncStorage.clear();
  const id = "66666666-6666-4666-8666-666666666666";
  const bodies = [];

  jest.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    if (options.method === "POST") {
      const body = JSON.parse(options.body);
      bodies.push(body);

      return body.clarify
        ? { ok: false, json: async () => ({ error: "clarification_disabled" }) }
        : { ok: true, json: async () => ({ requestId: id }) };
    }

    return {
      ok: true,
      json: async () => (String(url).includes("/events") ? { events: [] } : { status: "queued" }),
    };
  });

  const client = fakeAuthClient({ access_token: "fixture-token" });
  let tree;

  await act(async () => {
    tree = create(<Shell authClient={client} UserApp={() => <Text>fixture</Text>} />);
  });

  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());

  await act(async () =>
    tree.root.findByProps({ accessibilityLabel: "Collapse Morph" }).props.onLongPress(),
  );

  await act(async () => {
    tree.root
      .findByProps({ accessibilityLabel: "Backend HTTPS address" })
      .props.onChangeText("https://test.example.invalid");

    tree.root
      .findByProps({ accessibilityLabel: "App change request" })
      .props.onChangeText("Add a counter");
  });

  await act(async () => tree.root.findByProps({ testID: "request-submit" }).props.onPress());
  expect(bodies.map((body) => Boolean(body.clarify))).toEqual([true, false]);
  await act(async () => tree.unmount());
  await AsyncStorage.clear();
});

test("an answer refused because the channel is busy keeps the question open and says so", async () => {
  const id = await openPanel("queued");

  jest.spyOn(globalThis, "fetch").mockImplementation(async (url, options) => {
    if (options.method === "POST") {
      return { ok: false, json: async () => ({ error: "pipeline_busy" }) };
    }

    return {
      ok: true,
      json: async () =>
        String(url).includes("/events")
          ? { events: [] }
          : { status: "awaiting_user", clarification: { reasons: ["missing_detail"] } },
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

  expect(id).toBeTruthy();
  await act(async () => tree.root.findByProps({ testID: "morph-overlay" }).props.onPress());

  await act(async () =>
    tree.root
      .findByProps({ accessibilityLabel: "Answer to Morph" })
      .props.onChangeText("the button"),
  );

  await act(async () => tree.root.findByProps({ testID: "request-submit" }).props.onPress());
  expect(renderedText(tree)).toContain("Another change is being worked on");

  expect(
    tree.root.findAllByProps({ accessibilityLabel: "Answer to Morph" }).length,
  ).toBeGreaterThan(0);

  await act(async () => tree.unmount());
  await AsyncStorage.clear();
});
