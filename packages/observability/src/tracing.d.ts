/**
 * OpenTelemetry tracing. Starts only when OTEL_EXPORTER_OTLP_ENDPOINT is set,
 * so local runs and tests have no exporter. Spans never carry headers or
 * bodies: HTTP instrumentation is told to record no request or response headers.
 */
export interface TracingHandle {
    shutdown(): Promise<void>;
}
export declare function startTracing(service: string, env?: NodeJS.ProcessEnv): TracingHandle | null;
