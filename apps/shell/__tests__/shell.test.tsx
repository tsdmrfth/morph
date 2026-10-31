import React from 'react';
import { act, create } from 'react-test-renderer';
import { Text } from 'react-native';
import { Shell } from '../../../core/shell/src/Shell';

jest.mock('react-native-safe-area-context', () => {
  const actual = jest.requireActual('react-native-safe-area-context/jest/mock');
  return actual.default;
});
jest.mock('expo-updates', () => ({
  isEnabled: false,
  isEmbeddedLaunch: true,
  isEmergencyLaunch: false,
}));

// React 19 requires this for renderer act() support.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => jest.restoreAllMocks());

test('S0 mounts; unavailable backend never reports a queued or running request', async () => {
  let tree;
  await act(async () => { tree = create(<Shell UserApp={() => <Text>S0 fixture</Text>} />); });
  expect(tree.root.findByProps({ children: 'S0 fixture' })).toBeTruthy();
  const open = tree.root.findByProps({ testID: 'morph-overlay' });
  await act(async () => open.props.onPress());
  const send = tree.root.findByProps({ testID: "request-submit" });
  expect(send.props.accessibilityState.disabled).toBe(true);
  expect(JSON.stringify(tree.toJSON())).toContain('İstek gönderilmedi; çalışan iş yok.');
  await act(async () => tree.unmount());
});

test('a UserApp render failure leaves fallback and shell overlay usable', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  function BrokenApp() { throw new Error('controlled render failure'); }
  let tree;
  await act(async () => { tree = create(<Shell UserApp={BrokenApp} />); });
  expect(tree.root.findByProps({ testID: 'user-app-fallback' })).toBeTruthy();
  await act(async () => tree.root.findByProps({ testID: 'morph-overlay' }).props.onPress());
  expect(tree.root.findByProps({ testID: 'running-update-id' })).toBeTruthy();
  await act(async () => tree.unmount());
});

function fakeAuthClient(initialSession = null, verified = true) {
  let session = initialSession;
  let listener = () => {};
  const user = { id: 'fixture-user', email: 'test@example.invalid' };
  const auth = {
    getSession: jest.fn(async () => ({ data: { session }, error: null })),
    getUser: jest.fn(async () => verified ? { data: { user }, error: null } : { data: { user: null }, error: new Error('invalid token') }),
    onAuthStateChange: jest.fn(callback => { listener = callback; return { data: { subscription: { unsubscribe: jest.fn() } } }; }),
    startAutoRefresh: jest.fn(), stopAutoRefresh: jest.fn(),
    signInWithPassword: jest.fn(async () => { session = { access_token: 'fixture-token', user }; listener('SIGNED_IN', session); return { data: { session }, error: null }; }),
    signOut: jest.fn(async () => { session = null; listener('SIGNED_OUT', null); return { error: null }; }),
  };
  return { auth, emit: (event, session) => listener(event, session) };
}

test('verified login mounts UserApp; signout removes it and backend stays disabled', async () => {
  const client = fakeAuthClient();
  let tree;
  await act(async () => { tree = create(<Shell authClient={client} UserApp={() => <Text testID="private-app">private fixture</Text>} />); });
  expect(tree.root.findAllByProps({ testID: 'private-app' })).toHaveLength(0);
  await act(async () => {
    tree.root.findByProps({ testID: 'auth-email' }).props.onChangeText('test@example.invalid');
    tree.root.findByProps({ testID: 'auth-password' }).props.onChangeText('fixture-password');
  });
  await act(async () => tree.root.findByProps({ testID: 'auth-signin' }).props.onPress());
  expect(client.auth.getUser).toHaveBeenCalledWith('fixture-token');
  expect(tree.root.findByProps({ testID: 'private-app' })).toBeTruthy();
  await act(async () => tree.root.findByProps({ testID: 'morph-overlay' }).props.onPress());
  expect(tree.root.findByProps({ testID: 'request-submit' }).props.disabled).toBe(true);
  await act(async () => tree.root.findByProps({ testID: 'auth-signout' }).props.onPress());
  expect(tree.root.findAllByProps({ testID: 'private-app' })).toHaveLength(0);
  await act(async () => tree.unmount());
});

test('a stored session must pass server verification before UserApp mounts', async () => {
  const client = fakeAuthClient({ access_token: 'expired-token' }, false);
  let tree;
  await act(async () => { tree = create(<Shell authClient={client} UserApp={() => <Text testID="private-app">private</Text>} />); });
  expect(client.auth.getUser).toHaveBeenCalledWith('expired-token');
  expect(tree.root.findAllByProps({ testID: 'private-app' })).toHaveLength(0);
  expect(tree.root.findByProps({ testID: 'auth-retry' })).toBeTruthy();
  await act(async () => tree.unmount());
});

test('a valid stored session restores the verified user', async () => {
  const client = fakeAuthClient({ access_token: 'persisted-token' });
  let tree;
  await act(async () => { tree = create(<Shell authClient={client} UserApp={() => <Text testID="private-app">private</Text>} />); });
  expect(client.auth.getUser).toHaveBeenCalledWith('persisted-token');
  expect(tree.root.findByProps({ testID: 'private-app' })).toBeTruthy();
  await act(async () => tree.unmount());
  expect(client.auth.stopAutoRefresh).toHaveBeenCalled();
});

test('refreshing the same verified identity preserves UserApp state', async () => {
  const session = { access_token: 'persisted-token', user: { id: 'fixture-user' } };
  const client = fakeAuthClient(session);
  const mounted = jest.fn();
  const unmounted = jest.fn();
  function StatefulApp() {
    React.useEffect(() => { mounted(); return unmounted; }, []);
    return <Text>stateful fixture</Text>;
  }
  let tree;
  await act(async () => { tree = create(<Shell authClient={client} UserApp={StatefulApp} />); });
  await act(async () => client.emit('TOKEN_REFRESHED', { ...session, access_token: 'refreshed-token' }));
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(unmounted).not.toHaveBeenCalled();
  await act(async () => tree.unmount());
});
