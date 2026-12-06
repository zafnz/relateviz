/** How the page was loaded: by the RelateViz executable or by another server. */
export type HostKind = 'native' | 'static'

/**
 * Describes where the application is running, for display.
 *
 * Native-host detection (ADR-0002: checking the session endpoint) arrives
 * with connectivity in Stage 2.2; until then every page reports `static`.
 */
export function describeHost(location: Pick<Location, 'origin' | 'pathname'>): {
  kind: HostKind
  url: string
} {
  return { kind: 'static', url: location.origin + location.pathname }
}
