"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.startTracing = startTracing;
function startTracing(service, env = process.env) {
    const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT;
    if (!endpoint)
        return null;
    // Required lazily: the SDK is not loaded at all when tracing is off.
    /* eslint-disable @typescript-eslint/no-require-imports */
    const { NodeSDK } = require('@opentelemetry/sdk-node');
    const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
    const { HttpInstrumentation } = require('@opentelemetry/instrumentation-http');
    const { PgInstrumentation } = require('@opentelemetry/instrumentation-pg');
    const { resourceFromAttributes } = require('@opentelemetry/resources');
    const { ATTR_SERVICE_NAME } = require('@opentelemetry/semantic-conventions');
    /* eslint-enable @typescript-eslint/no-require-imports */
    const sdk = new NodeSDK({
        resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: service }),
        traceExporter: new OTLPTraceExporter({ url: `${endpoint.replace(/\/$/, '')}/v1/traces` }),
        instrumentations: [
            new HttpInstrumentation({ headersToSpanAttributes: { client: { requestHeaders: [], responseHeaders: [] }, server: { requestHeaders: [], responseHeaders: [] } } }),
            // Statement text may hold literal values; record only the operation.
            new PgInstrumentation({ enhancedDatabaseReporting: false }),
        ],
    });
    sdk.start();
    return { shutdown: () => sdk.shutdown() };
}
//# sourceMappingURL=tracing.js.map