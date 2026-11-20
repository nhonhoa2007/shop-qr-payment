import type { Instrumentation } from 'next';

export const onRequestError: Instrumentation.onRequestError = (_error, request, context) => {
  // Use the route template, never the raw URL, headers, body or error message.
  console.error(JSON.stringify({ event: 'request_error', route: context.routePath,
    method: request.method, routeType: context.routeType }));
};
