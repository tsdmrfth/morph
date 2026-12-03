/** Contract v1. Type-only; host adapters must be supplied by a matching shell. */
export type Json =
  null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

export interface StorageAdapter {
  get(key: string): Promise<Json | null>;
  set(key: string, value: Json): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface HttpRequest {
  readonly url: string;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Json;
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Json;
}

export interface HttpAdapter {
  request(request: HttpRequest): Promise<HttpResponse>;
}

export interface TelemetryAdapter {
  track(event: string, properties?: Readonly<Record<string, Json>>): void;
}

export interface FeatureProps {
  readonly storage: StorageAdapter;
  readonly http: HttpAdapter;
  readonly telemetry: TelemetryAdapter;
}
