import { Pressable, StyleSheet, Text, View } from "react-native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { NavigationContainer, useNavigation } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

// Tabs for the main areas, a stack on top for screens that open from them. One NavigationContainer, at the root.
type TabParams = { Home: undefined; Settings: undefined };

type RootParams = { Tabs: undefined; Detail: { id: string } };

const Tab = createBottomTabNavigator<TabParams>();
const Stack = createNativeStackNavigator<RootParams>();

function Home() {
  const navigation = useNavigation<NativeStackNavigationProp<RootParams>>();

  return (
    <View style={styles.page}>
      <Text style={styles.title}>Home</Text>
      <Pressable
        testID="open-detail"
        accessibilityRole="button"
        accessibilityLabel="Open the detail screen"
        style={styles.button}
        onPress={() => navigation.navigate("Detail", { id: "42" })}
      >
        <Text style={styles.buttonText}>Open detail</Text>
      </Pressable>
    </View>
  );
}

function Settings() {
  return (
    <View style={styles.page}>
      <Text style={styles.title}>Settings</Text>
    </View>
  );
}

function Tabs() {
  return (
    <Tab.Navigator>
      <Tab.Screen name="Home" component={Home} />
      <Tab.Screen name="Settings" component={Settings} />
    </Tab.Navigator>
  );
}

function Detail({ route }: { route: { params: { id: string } } }) {
  return (
    <View style={styles.page}>
      <Text testID="detail-id" style={styles.title}>
        Item {route.params.id}
      </Text>
    </View>
  );
}

export default function NavigationExample() {
  return (
    <NavigationContainer>
      <Stack.Navigator>
        <Stack.Screen name="Tabs" component={Tabs} options={{ headerShown: false }} />
        <Stack.Screen name="Detail" component={Detail} options={{ title: "Detail" }} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 24 },
  title: { fontSize: 22, fontWeight: "600" },
  button: {
    backgroundColor: "#2563eb",
    borderRadius: 8,
    paddingHorizontal: 20,
    paddingVertical: 12,
  },
  buttonText: { color: "#ffffff", fontSize: 16 },
});
