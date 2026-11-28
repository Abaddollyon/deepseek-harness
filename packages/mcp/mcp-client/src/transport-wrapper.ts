/**
 * Transport-wrapped mcp-client plugin objects, kept off the plugin entry so
 * the Loader's module namespace stays the four plugin exports.
 *
 * @module @deepseek-ai/dsh-mcp-client/transport-wrapper
 */

import type { Context } from '@deepseek-ai/cordis'
import type { McpServerInstance } from './host.ts'
import { Config, inject, name } from './index.ts'
import type { TransportWrapper } from './index.ts'
import { mount } from './mount.ts'
import { connectionStatusIn } from './status.ts'

/**
 * Build an mcp-client plugin whose connection generations connect through `wrap`.
 * It accepts the same {@link Config} and keeps the namespace, status, startup, tool, and disposal behavior of the plugin module.
 * @param wrap - caller-owned wrapper around each generation's configured transport.
 * @returns a plugin object mounted with `ctx.plugin(plugin, config)`.
 */
export function withTransportWrapper(wrap: TransportWrapper): {
  name: typeof name
  inject: typeof inject
  Config: typeof Config
  apply: (ctx: Context, config: Config) => Promise<void>
} {
  return { name, inject, Config, apply: (ctx: Context, config: Config) => mount(ctx, config, wrap) }
}

/**
 * Mount one transport-wrapped mcp-client instance on `ctx`, returning the same
 * activation and disposal handle as {@link McpClientHost.mount}.
 * @param ctx - context whose Fiber owns the mounted instance.
 * @param config - resolved server configuration.
 * @param wrap - caller-owned wrapper around each generation's configured transport.
 * @returns the instance's activation handle (resolving to its connection status) and disposal.
 */
export function mountWithTransportWrapper(
  ctx: Context,
  config: Config,
  wrap: TransportWrapper,
): McpServerInstance {
  const fiber = ctx.plugin(withTransportWrapper(wrap), config)
  return {
    ready: fiber.await().then(() => {
      const status = connectionStatusIn(fiber)
      /* v8 ignore next -- an instance registers its status cell before its activation completes */
      if (status === undefined) throw new Error(`mcp-client(${config.serverName}): activated without connection status`)
      return status
    }),
    dispose: async () => {
      await fiber.dispose()
      return connectionStatusIn(fiber)?.closure()
    },
  }
}
